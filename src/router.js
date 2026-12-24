import { updateActiveNavLink, getRandomPoem } from './utils/navigation.js';
import { setNotFoundSEO, updateSEO } from './utils/seo.js';
import { setStructuredData } from './utils/structured-data.js';
import { buildUrl } from './utils/url.js';
import { unwrapSafeHTML } from './utils/html.js';
import { reportError } from './utils/error-reporter.js';
import legacyRedirects from '../scripts/legacy-redirects.json';

export const routes = {
  '/': () => import('./pages/home.js').then(m => m.default),
  '/poema/:slug': () => import('./pages/poem.js').then(m => m.default),
  '/admin': () => import('./pages/admin.js').then(m => m.default),
  '/login': () => import('./pages/login.js').then(m => m.default),
  '/sobre': () => import('./pages/about.js').then(m => m.default),
  '/colecoes': () => import('./pages/collections.js').then(m => m.default),
  '/colecao/:slug': () => import('./pages/collection.js').then(m => m.default),
  '/sentimentos': () => import('./pages/sentiments.js').then(m => m.default),
  '/sentimento/:slug': () => import('./pages/sentiment.js').then(m => m.default),
  '/favoritos': () => import('./pages/favorites.js').then(m => m.default),
  '/arquivo': () => import('./pages/archive.js').then(m => m.default),
  '/unsubscribe': () => import('./pages/unsubscribe.js').then(m => m.default),
  '/cancelar-inscricao': () => import('./pages/unsubscribe.js').then(m => m.default),
  '/confirmar-inscricao': () => import('./pages/confirm-subscription.js').then(m => m.default),
  '/confirm-subscription': () => import('./pages/confirm-subscription.js').then(m => m.default)
};

let currentViewComponent = null;
const scrollPositions = new Map();

// Uma renderização por vez: iniciar outra aborta a anterior (RF03)
let activeRender = null;
// Caminho + query da última rota renderizada; popstate para ela não re-renderiza (RF02)
let lastRouteKey = null;
// O DOM pré-renderizado só vale para a primeira renderização de cada <main>
const renderedViews = new WeakSet();
// Espera antes de trocar a página anterior por um esqueleto quando o carregamento demora (CA08)
const SKELETON_DELAY_MS = 120;

const ROUTE_SKELETON = `
  <div class="route-skeleton fade-in" aria-hidden="true">
    <div class="skeleton" style="width: 60%; max-width: 400px; height: 40px; margin: 0 auto var(--space-lg) auto;"></div>
    <div class="skeleton" style="width: 80%; height: 20px; margin: 0 auto var(--space-sm) auto;"></div>
    <div class="skeleton" style="width: 70%; height: 20px; margin: 0 auto var(--space-sm) auto;"></div>
    <div class="skeleton" style="width: 75%; height: 20px; margin: 0 auto;"></div>
  </div>
`;

function normalizeRouteKey(rawPath) {
  const basePath = import.meta.env.BASE_URL;
  let path = rawPath || '/';
  const cleanBasePath = basePath.replace(/\/$/, '');
  if (cleanBasePath && (path.startsWith(cleanBasePath + '/') || path === cleanBasePath)) {
    path = path.slice(cleanBasePath.length) || '/';
  }
  return '/' + path.replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
}

/**
 * Informa ao router que a URL foi reescrita sem mudar o conteúdo exibido
 * (ex.: a busca limpando seus parâmetros ao fechar).
 */
export function syncRouteKey() {
  lastRouteKey = normalizeRouteKey(window.location.pathname) + window.location.search;
}

// A View Transition anima apenas a troca síncrona do DOM; o carregamento fica fora dela (RF08)
async function swapView(update) {
  if (!document.startViewTransition) {
    update();
    return;
  }
  let transition;
  try {
    transition = document.startViewTransition(() => { update(); });
  } catch {
    update();
    return;
  }
  transition?.finished?.catch(() => {});
  transition?.ready?.catch(() => {});
  await transition?.updateCallbackDone;
}

export async function router(eventOrOptions = null) {
  const isPopState = Boolean(
    (eventOrOptions && typeof PopStateEvent !== 'undefined' && eventOrOptions instanceof PopStateEvent) ||
    eventOrOptions?.type === 'popstate' ||
    eventOrOptions?.isPopState === true
  );
  const basePath = import.meta.env.BASE_URL; // e.g. "/" or "/poemas/"
  let path = window.location.pathname;
  
  // Normalize paths for matching
  const cleanBasePath = basePath.replace(/\/$/, ''); // Remove trailing slash if exists
  
  if (cleanBasePath && (path.startsWith(cleanBasePath + '/') || path === cleanBasePath)) {
    path = path.slice(cleanBasePath.length) || '/';
  }
  
  // Ensure path starts with / and remove duplicate and trailing slashes (except root)
  path = '/' + path.replace(/\/+/g, '/').replace(/^\/|\/$/g, '');

  // RF02: popstate só de estado ou hash (fechar a busca, âncoras) mantém a página como está
  const routeKey = path + window.location.search;
  if (isPopState && routeKey === lastRouteKey) return;

  // Check legacy redirects (e.g. /?p=277, /2021/02/18/277, etc.)
  const fullPathWithQuery = path + window.location.search;
  const legacyTarget = legacyRedirects[fullPathWithQuery] || legacyRedirects[window.location.search] || legacyRedirects[path];
  if (legacyTarget && legacyTarget !== path && legacyTarget !== fullPathWithQuery) {
    navigateTo(legacyTarget, { replace: true });
    return;
  }

  // Redirecionamento dinâmico de permalinks do WordPress: /YYYY/MM/DD/:slug
  const wpDateMatch = path.match(/^\/\d{4}\/\d{2}\/\d{2}\/([^/]+)\/?$/);
  if (wpDateMatch && wpDateMatch[1]) {
    const slug = wpDateMatch[1];
    navigateTo(`/poema/${slug}/`, { replace: true });
    return;
  }

  // Redirecionamento de ID do WordPress: /?p=:id
  const pParam = new URLSearchParams(window.location.search).get('p');
  if (pParam && path === '/') {
    const pTarget = legacyRedirects[`/?p=${pParam}`];
    if (pTarget) {
      navigateTo(pTarget, { replace: true });
      return;
    }
  }

  // RF09 & CT04: Redirecionar /tag/<slug> e /?tag=<slug> para /sentimento/<slug>/
  if (path.startsWith('/tag/')) {
    const tagSlug = path.replace(/^\/tag\/?/, '').replace(/\/$/, '');
    if (tagSlug) {
      navigateTo(`/sentimento/${tagSlug}/`, { replace: true });
      return;
    }
  }

  const searchTag = new URLSearchParams(window.location.search).get('tag');
  if (searchTag && path === '/') {
    navigateTo(`/sentimento/${searchTag}/`, { replace: true });
    return;
  }

  if (path === '/info') {
    navigateTo('/sobre/', { replace: true });
    return;
  }

  if (path === '/explore') {
    navigateTo('/colecoes/', { replace: true });
    return;
  }
  
  activeRender?.abort();
  const controller = new AbortController();
  activeRender = controller;
  const { signal } = controller;
  lastRouteKey = routeKey;

  if (path === '/aleatorio') {
    // Sorteio vindo de rota substitui a entrada, para "Voltar" não cair de novo aqui (RF05)
    await getRandomPoem(null, { replace: true, signal });
    return;
  }

  const view = document.getElementById('main-content');
  if (view) {
    if (renderedViews.has(view)) view.removeAttribute('data-prerendered');
    renderedViews.add(view);
  }

  const targetScrollY = isPopState ? (scrollPositions.get(path) ?? 0) : 0;
  const searchParams = Object.fromEntries(new URLSearchParams(window.location.search));

  let hasLeftPreviousView = false;
  const leaveCurrentView = () => {
    if (hasLeftPreviousView) return;
    hasLeftPreviousView = true;

    if (!isPopState) {
      window.scrollTo(0, 0);
    }

    // Cleanup previous component if it exists
    if (currentViewComponent && typeof currentViewComponent.cleanup === 'function') {
      currentViewComponent.cleanup();
    }
    currentViewComponent = null;

    // Manage header search visibility
    const overlaySearchInput = document.getElementById('overlay-search-input');
    if (path !== '/') {
      if (overlaySearchInput) overlaySearchInput.value = ''; // Reset on page change
    }

    // Manage body classes for specific layouts
    document.body.classList.remove('is-poem-page');
    if (path.includes('/poema/')) {
      document.body.classList.add('is-poem-page');
    }

    const mobileBrand = document.getElementById('mobile-brand');
    if (mobileBrand) {
      if (path === '/') {
        mobileBrand.style.display = 'none';
      } else {
        mobileBrand.style.display = 'block';
      }
    }
  };

  const updateView = async () => {
    // Find matching route
    let match = null;
    let params = {};
    
    for (const [routePattern, componentFn] of Object.entries(routes)) {
      const cleanPattern = '/' + routePattern.replace(/\/+/g, '/').replace(/^\/|\/$/g, '');

      if (cleanPattern === path) {
        match = componentFn;
        break;
      }
      
      // Check for params like :slug
      if (cleanPattern.includes(':')) {
        const patternParts = cleanPattern.split('/').filter(Boolean);
        const pathParts = path.split('/').filter(Boolean);
        
        if (patternParts.length === pathParts.length) {
          let isMatch = true;
          for (let i = 0; i < patternParts.length; i++) {
            if (patternParts[i].startsWith(':')) {
              const paramName = patternParts[i].substring(1);
              try {
                params[paramName] = decodeURIComponent(pathParts[i]);
              } catch (_) {
                params[paramName] = pathParts[i];
              }
            } else if (patternParts[i] !== pathParts[i]) {
              isMatch = false;
              break;
            }
          }
          if (isMatch) {
            match = componentFn;
            break;
          }
        }
      }
    }
    
    if (match) {
      // RF07: Reconhecer as duas formas e, ao navegar via SPA, atualizar a URL para a forma com barra
      if (!window.location.pathname.endsWith('/')) {
        const normalizedPath = window.location.pathname + '/';
        window.history.replaceState(
          window.history.state,
          '',
          normalizedPath + window.location.search + window.location.hash
        );
      }

      // Se o código da rota ou os dados demorarem, a página anterior dá lugar a um esqueleto
      const previousContent = view?.firstChild;
      const skeletonTimer = view && !view.hasAttribute('data-prerendered')
        ? setTimeout(() => {
          swapView(() => {
            if (signal.aborted || view.firstChild !== previousContent) return;
            leaveCurrentView();
            view.innerHTML = unwrapSafeHTML(ROUTE_SKELETON);
          }).catch(() => {});
        }, SKELETON_DELAY_MS)
        : null;

      try {
        const component = await match();
        if (signal.aborted) return;

        let rendering;
        await swapView(() => {
          if (signal.aborted) return;
          leaveCurrentView();
          currentViewComponent = component;
          rendering = Promise.resolve(component.render(view, { ...params, ...searchParams }, { signal }));
          rendering.catch(() => {});
        });
        await rendering;
        if (signal.aborted) return;

        if (isPopState) {
          window.scrollTo(0, targetScrollY);
        }
        try { sessionStorage.removeItem('chunk_retry'); } catch (_) {}
        
        // Update active nav state
        updateActiveNavLink();
        
        const isNotFoundState = Boolean(view?.querySelector('.not-found-page'));

        // O título definido pela página prevalece; na 404 vale o de setNotFoundSEO (RF04)
        if (!isNotFoundState && component.meta && component.meta.title) {
          const currentTitle = document.title;
          const metaTitle = component.meta.title;
          if (!currentTitle.includes(metaTitle)) {
             document.title = metaTitle.includes('Natanael Fernando Gatti Brentano')
               ? metaTitle
               : `${metaTitle} — Natanael Fernando Gatti Brentano`;
          }
        }

        if (component.meta && component.meta.robots) {
          let robotsTag = document.querySelector('meta[name="robots"]');
          if (!robotsTag) {
            robotsTag = document.createElement('meta');
            robotsTag.setAttribute('name', 'robots');
            document.head.appendChild(robotsTag);
          }
          robotsTag.setAttribute('content', component.meta.robots);
          if (component.meta.robots.includes('noindex')) {
            setStructuredData([]);
          }
        } else if (!isNotFoundState) {
          let robotsTag = document.querySelector('meta[name="robots"]');
          if (!robotsTag) {
            robotsTag = document.createElement('meta');
            robotsTag.setAttribute('name', 'robots');
            document.head.appendChild(robotsTag);
          }
          robotsTag.setAttribute('content', 'index, follow');
        }

        // RF07: Garantir que nenhuma rota SPA herde dados de <head> da rota anterior
        const currentCanonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
        const expectedCanonicalUrl = buildUrl(path);
        if (!isNotFoundState && currentCanonical !== expectedCanonicalUrl) {
          const metaTitle = component.meta?.title;
          const defaultPageTitle = metaTitle
            ? (metaTitle.includes('Natanael Fernando Gatti Brentano') ? metaTitle : `${metaTitle} — Natanael Fernando Gatti Brentano`)
            : 'Poemas Brasileiros — Natanael Fernando Gatti Brentano';

          updateSEO({
            title: defaultPageTitle,
            description: component.meta?.description || '',
            url: expectedCanonicalUrl,
            robots: component.meta?.robots || undefined,
            structuredData: []
          });
        }

        // Anunciar para tecnologias assistivas (leitores de tela)
        const pageTitle = isNotFoundState ? 'Página não encontrada' : (component.meta?.title || 'Página');
        const announcer = document.getElementById('route-announcer');
        if (announcer) {
          announcer.textContent = '';
          setTimeout(() => {
            announcer.textContent = `Navegando para: ${pageTitle}`;
          }, 50);
        }

        // Rastrear visita
        if (path !== '/admin' && path !== '/login' && !path.includes('/poema/')) {
          const runTracking = () => {
            import('./utils/analytics.js')
              .then(m => m.trackPageView(path))
              .catch(err => console.debug?.('[analytics]', err));
          };
          if ('requestIdleCallback' in window) {
            window.requestIdleCallback(runTracking);
          } else {
            setTimeout(runTracking, 200);
          }
        }
      } catch (e) {
        // Falha de uma navegação já abandonada não pode escrever sobre a página atual
        if (signal.aborted) return;
        lastRouteKey = null;
        leaveCurrentView();
        console.error('[Router Error]', e);
        
        const errStr = String(e?.message || e || '');
        const isChunkError = 
          errStr.includes('Failed to fetch dynamically imported module') || 
          errStr.includes('Importing a module script failed') ||
          errStr.includes('error loading dynamically imported module') ||
          errStr.includes('failed to load module script') ||
          e?.name === 'ChunkLoadError';

        reportError(e, {
          category: isChunkError ? 'chunk' : 'router',
          severity: isChunkError ? 'warning' : 'error',
          route_or_task: path,
          context: {
            isChunkError,
            search: window.location.search || ''
          }
        });

        if (isChunkError) {
          let hasRetried = false;
          try {
            hasRetried = sessionStorage.getItem('chunk_retry') === 'true';
            if (!hasRetried) sessionStorage.setItem('chunk_retry', 'true');
          } catch (_) {}

          if (!hasRetried) {
            const clearAndReload = async () => {
              try {
                if ('caches' in window) {
                  const names = await caches.keys();
                  await Promise.all(names.map(n => caches.delete(n)));
                }
                if ('serviceWorker' in navigator) {
                  const registrations = await navigator.serviceWorker.getRegistrations();
                  for (const reg of registrations) {
                    await reg.update().catch(() => {});
                  }
                }
              } catch (_) {}
              window.location.reload();
            };
            clearAndReload();
            return;
          }
        }

        const errorText = String(e.stack || e.message || e);
        const safeErrorText = errorText
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#039;');
        view.innerHTML = unwrapSafeHTML(`
          <div style="padding: 2rem; text-align: center; max-width: 600px; margin: 3rem auto;">
            <h2>Erro ao carregar a página.</h2>
            <p style="color: var(--text-muted); margin: 1rem 0;">Uma nova versão do site pode ter sido publicada.</p>
            <button id="chunk-reload-btn" class="btn-primary" style="margin-bottom: 1.5rem; cursor: pointer;">Recarregar página</button>
            <pre style="color: red; text-align: left; padding: 1rem; background: #222; overflow-x: auto; font-size: 12px; border-radius: 4px;">${safeErrorText}</pre>
          </div>
        `);
        const reloadBtn = document.getElementById('chunk-reload-btn');
        if (reloadBtn) {
          reloadBtn.addEventListener('click', async () => {
            try {
              sessionStorage.removeItem('chunk_retry');
              if ('caches' in window) {
                const names = await caches.keys();
                await Promise.all(names.map(n => caches.delete(n)));
              }
              if ('serviceWorker' in navigator) {
                const registrations = await navigator.serviceWorker.getRegistrations();
                for (const reg of registrations) {
                  await reg.unregister().catch(() => {});
                }
              }
            } catch (_) {}
            window.location.reload();
          });
        }
      } finally {
        clearTimeout(skeletonTimer);
      }
    } else {
      await swapView(() => {
        if (signal.aborted) return;
        leaveCurrentView();
        setNotFoundSEO();
        view.innerHTML = unwrapSafeHTML(`
          <div class="not-found-page fade-in">
            <p class="not-found-label">404</p>
            <h2 class="not-found-title">Página não encontrada</h2>
            <p class="not-found-desc">O poema que você procura pode ter mudado de endereço — ou nunca existiu.</p>
            <a href="${import.meta.env.BASE_URL}" data-link class="not-found-link">← Voltar para o início</a>
          </div>
        `);
      });
    }
  };

  await updateView();
}

export function navigateTo(url, { replace = false } = {}) {
  const currentKey = normalizeRouteKey(window.location.pathname);
  scrollPositions.set(currentKey, window.scrollY || 0);

  const basePath = import.meta.env.BASE_URL;
  let finalUrl = url;
  
  if (url.startsWith('/') && basePath !== '/') {
    const cleanBase = basePath.endsWith('/') ? basePath.slice(0, -1) : basePath;
    // Only prepend if not already present (checking for trailing slash, query string, or exact match)
    const alreadyHasBase = url === cleanBase || url.startsWith(cleanBase + '/') || url.startsWith(cleanBase + '?');
    if (!alreadyHasBase) {
      finalUrl = cleanBase + url;
    }
  }
  
  if (replace) {
    history.replaceState(null, null, finalUrl);
  } else {
    history.pushState(null, null, finalUrl);
  }
  router();
}


export function initRouter() {
  window.removeEventListener('popstate', window.__routerPopstateHandler);
  window.__routerPopstateHandler = router;
  window.addEventListener('popstate', window.__routerPopstateHandler);

  if (!window.__vitePreloadErrorHandler) {
    window.__vitePreloadErrorHandler = (event) => {
      event.preventDefault();
      reportError(event?.payload || new Error('vite:preloadError'), {
        category: 'chunk',
        severity: 'warning',
        route_or_task: window.location.pathname || '/',
        context: { event: 'vite:preloadError' }
      });
      let hasRetried = false;
      try {
        hasRetried = sessionStorage.getItem('chunk_retry') === 'true';
        if (!hasRetried) sessionStorage.setItem('chunk_retry', 'true');
      } catch (_) {}

      if (!hasRetried) {
        const clearAndReload = async () => {
          try {
            if ('caches' in window) {
              const names = await caches.keys();
              await Promise.all(names.map(n => caches.delete(n)));
            }
            if ('serviceWorker' in navigator) {
              const registrations = await navigator.serviceWorker.getRegistrations();
              for (const reg of registrations) {
                await reg.update().catch(() => {});
              }
            }
          } catch (_) {}
          window.location.reload();
        };
        clearAndReload();
      }
    };
    window.addEventListener('vite:preloadError', window.__vitePreloadErrorHandler);
  }
  
  document.body.removeEventListener('click', window.__routerClickHandler);
  window.__routerClickHandler = (e) => {
    const link = e.target.closest('[data-link]');
    
    if (!link) return;

    // Allow opening in new tab with modifiers or middle click
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }

    // Allow native behavior for target="_blank"
    if (link.target === '_blank') {
      return;
    }

    // Allow native behavior for external links
    if (link.origin && link.origin !== window.location.origin) {
      return;
    }

    e.preventDefault();
    let targetHref = link.getAttribute('href') || link.href;
    const collectionSlug = link.dataset?.collectionSlug;
    if (collectionSlug && targetHref.includes('/poema/') && !targetHref.includes('colecao=')) {
      const separator = targetHref.includes('?') ? '&' : '?';
      targetHref = `${targetHref}${separator}colecao=${encodeURIComponent(collectionSlug)}`;
    }
    navigateTo(targetHref);
  };
  document.body.addEventListener('click', window.__routerClickHandler);

  // Handle redirect from 404.html (sessionStorage or ?redirect= fallback)
  const sanitizeRedirectPath = (raw) => {
    if (typeof raw !== 'string' || !raw) return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
      return null;
    }
    try {
      const parsed = new URL(trimmed, window.location.origin);
      if (parsed.origin !== window.location.origin) return null;
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return null;
    }
  };

  let redirect = null;
  try {
    redirect = sessionStorage.getItem('redirect');
    if (redirect) sessionStorage.removeItem('redirect');
  } catch (_) {}

  if (!redirect) {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const redirectParam = urlParams.get('redirect');
      if (redirectParam) {
        redirect = decodeURIComponent(redirectParam);
      }
    } catch (_) {
      redirect = null;
    }
  }

  const safeRedirect = sanitizeRedirectPath(redirect);
  if (safeRedirect) {
    try {
      window.history.replaceState(null, null, safeRedirect);
    } catch (_) {}
  }
  
  router();
}

