import { updateSEO } from '../utils/seo.js';
import { websiteSchema } from '../utils/structured-data.js';
import { newsletter } from '../components/newsletter.js';
import { getRandomPoem } from '../utils/navigation.js';
import { filterChips } from '../components/filter-chips.js';
import { normalizeTag, formatTag, slugifyTag } from '../utils/tags.js';
import { stripHtml, escapeHtml, unwrapSafeHTML } from '../utils/html.js';
import { getPoemOfDay } from '../utils/poemOfDay.js';
import { getPublishedPoems } from '../utils/poems-store.js';
import { getSentimentName } from '../data/sentiments.js';
import { getFavoriteSlugs } from '../utils/favorites.js';
import { filterPublishedMostRead, renderMostReadMarkup, MOST_READ_LIMIT } from '../utils/most-read.js';
import { getReadingHistory, CONTINUE_READING_DISMISSED_KEY } from '../utils/reading-history.js';

let cachedMostReadData = null;

export { CONTINUE_READING_DISMISSED_KEY };

/** Próximo poema publicado da coleção em que a última leitura aconteceu, ou null. */
function findNextInCollection(item, publishedPoems) {
  // A página do poema já gravou o vizinho na ordem da coleção (manual ou curada); '' é o último
  if (typeof item.nextSlug === 'string') {
    return publishedPoems.find(p => p.slug === item.nextSlug) || null;
  }

  // Leituras gravadas sem o vizinho: ordem cronológica
  const colPoems = publishedPoems
    .filter(p => Array.isArray(p.collection_slugs) && p.collection_slugs.includes(item.collectionSlug))
    .sort((a, b) => {
      const tA = a.published_at ? new Date(a.published_at).getTime() : 0;
      const tB = b.published_at ? new Date(b.published_at).getTime() : 0;
      return tA - tB;
    });
  const idx = colPoems.findIndex(p => p.slug === item.slug);
  return idx >= 0 ? colPoems[idx + 1] || null : null;
}

/**
 * Constrói o HTML do bloco "Continuar lendo" (RF01, RF02, RF03, RF04, RNF01, RNF02).
 * Deve ser chamado apenas no cliente (usa localStorage).
 *
 * @param {Array<object>} publishedPoems - poemas publicados (para validar slugs, RF04/CA04)
 * @param {string} baseUrl
 * @returns {{ html: string, lastSlug: string, lastTitle: string }} ou { html: '' } quando não há bloco
 */
export function buildContinueReadingHtml(publishedPoems, baseUrl = '/') {
  try {
    const dismissed = localStorage.getItem(CONTINUE_READING_DISMISSED_KEY);
    if (dismissed === 'true') return { html: '' };

    const history = getReadingHistory();
    if (!history || history.length === 0) return { html: '' };

    // RF04/CA04: ignorar itens cujo poema não está mais publicado
    const publishedSlugs = new Set((publishedPoems || []).map(p => p.slug));
    const validHistory = history.filter(item => publishedSlugs.has(item.slug));
    if (validHistory.length === 0) return { html: '' };

    const last = validHistory[0];

    // RF02/CA02: se a leitura foi dentro de uma coleção, procurar o próximo poema
    let nextInCollectionHtml = '';
    if (last.collectionSlug) {
      const next = findNextInCollection(last, publishedPoems || []);
      if (next) {
        nextInCollectionHtml = `
          <a
            href="${baseUrl}poema/${escapeHtml(next.slug)}/?colecao=${encodeURIComponent(last.collectionSlug)}"
            data-link
            class="continue-reading-next-link"
          >Próximo da coleção: ${escapeHtml(next.title)} →</a>`;
      }
    }

    const html = `
      <section class="continue-reading-block${nextInCollectionHtml ? ' has-next' : ''} fade-in" aria-label="Continuar lendo" id="continue-reading-block">
        <div class="continue-reading-inner">
          <span class="continue-reading-label">— continuar lendo —</span>
          <a href="${baseUrl}poema/${escapeHtml(last.slug)}/" data-link class="continue-reading-link">
            ${escapeHtml(last.title)}
          </a>
          ${nextInCollectionHtml}
          <button
            type="button"
            class="continue-reading-dismiss"
            id="continue-reading-dismiss-btn"
            aria-label="Dispensar bloco continuar lendo"
            title="Dispensar"
          >×</button>
        </div>
      </section>
    `;

    return { html, lastSlug: last.slug, lastTitle: last.title };
  } catch (_) {
    return { html: '' };
  }
}

export function resetMostReadClientCache() {
  cachedMostReadData = null;
}

async function getClientMostReadItems(baseUrl = '/') {
  if (Array.isArray(cachedMostReadData)) {
    return cachedMostReadData;
  }

  if (typeof document !== 'undefined') {
    const scriptEl = document.getElementById('__MOST_READ__');
    if (scriptEl && scriptEl.textContent) {
      try {
        const parsed = JSON.parse(scriptEl.textContent);
        if (Array.isArray(parsed)) {
          cachedMostReadData = parsed;
          return cachedMostReadData;
        }
      } catch (_) {}
    }
  }

  const isVitest = typeof process !== 'undefined' && Boolean(process.env?.VITEST);
  if (typeof fetch === 'function' && (!isVitest || globalThis.__ENABLE_MOST_READ_FETCH_TEST__)) {
    try {
      const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
      const response = await fetch(`${base}most-read.json`);
      if (response && response.ok) {
        const payload = await response.json();
        if (Array.isArray(payload?.poems)) {
          cachedMostReadData = payload.poems;
          return cachedMostReadData;
        }
      }
    } catch (_) {}
  }

  return [];
}

export default {
  meta: {
    title: 'Poemas Brasileiros — Natanael Fernando Gatti Brentano'
  },
  cleanup() {
    this.meta = {
      title: 'Poemas Brasileiros — Natanael Fernando Gatti Brentano'
    };
  },
  async render(container, params = {}, { signal } = {}) {
    const activeTags = params.tags ? params.tags.split(',') : [];
    const activeCols = params.cols ? params.cols.split(',') : [];
    const activeTagLegacy = params.tag ? [decodeURIComponent(params.tag)] : []; // Support legacy /tag/:tag
    const tags = [...new Set([...activeTags, ...activeTagLegacy])];

    const searchParams = new URLSearchParams(window.location.search);
    const hasFilterOrSearch = tags.length > 0 || 
      activeCols.length > 0 || 
      Boolean(params.q) || 
      Boolean(params.busca) ||
      searchParams.has('tags') || 
      searchParams.has('cols') || 
      searchParams.has('tag') || 
      searchParams.has('q') || 
      searchParams.has('busca') || 
      searchParams.has('col') ||
      searchParams.has('sent') ||
      searchParams.has('tam') ||
      searchParams.has('audio') ||
      searchParams.has('page');

    this.meta = {
      title: 'Poemas Brasileiros — Natanael Fernando Gatti Brentano',
      robots: hasFilterOrSearch ? 'noindex, follow' : null
    };

    let seoTitle = 'Poemas Brasileiros — Natanael Fernando Gatti Brentano';
    if (tags.length > 0 || activeCols.length > 0) {
      const parts = [];
      if (tags.length > 0) parts.push(`Sentimentos: ${tags.join(', ')}`);
      if (activeCols.length > 0) parts.push(`Coleções: ${activeCols.join(', ')}`);
      seoTitle = `${parts.join(' | ')} — Natanael Fernando Gatti Brentano`;
    }

    updateSEO({
      title: seoTitle,
      description: 'Poemas e poesia contemporânea de Natanael Fernando Gatti Brentano. Uma coleção de versos originais em português sobre amor, tempo, efêmero e o cotidiano.',
      url: 'https://nfgbrentano.art.br/',
      type: 'website',
      robots: hasFilterOrSearch ? 'noindex, follow' : null,
      structuredData: hasFilterOrSearch ? [] : [websiteSchema()]
    });
    
    const isFiltering = tags.length > 0 || activeCols.length > 0;
    const isPrerendered = container.getAttribute('data-prerendered') === '/' && !isFiltering;
    const BASE_URL = import.meta.env.BASE_URL;

    const heroHtml = `
      <section class="home-hero fade-in">
        <h1 class="home-title">Poemas de Natanael Fernando Gatti Brentano</h1>
        <p class="home-description">
          Poesia brasileira contemporânea em língua portuguesa. Reflexões sobre o tempo, o amor, a efemeridade e a beleza das coisas simples do cotidiano. O acervo reúne mais de 200 poemas publicados em coleções temáticas. Conheça as <a href="${BASE_URL}colecoes/" data-link>coleções temáticas</a>, explore por <a href="${BASE_URL}sentimentos/" data-link>sentimentos</a> e saiba mais <a href="${BASE_URL}sobre/" data-link>sobre o autor</a>.
        </p>
      </section>
    `;
    
    const skeletonHtml = `
      <div class="home-layout">
        ${heroHtml}
        ${!isFiltering ? `
        <section class="poem-of-day" aria-hidden="true" style="min-height: 180px;">
          <div class="skeleton" style="width: 140px; height: 14px; margin: 0 auto var(--space-sm) auto; border-radius: 4px;"></div>
          <div class="skeleton" style="width: 50%; max-width: 320px; height: 28px; margin: 0 auto var(--space-sm) auto; border-radius: 4px;"></div>
          <div class="skeleton" style="width: 75%; max-width: 480px; height: 20px; margin: 0 auto; border-radius: 4px;"></div>
        </section>
        ` : ''}

        <section class="poems-list" style="padding-top: var(--space-xl);">
          <div class="discovery-filters" style="margin-bottom: var(--space-xl);">
            <div class="filter-section">
              <div class="filter-group">
                <span class="filter-label">Sentimentos:</span>
                <div class="filter-chips">
                  <div class="skeleton" style="width: 65px; height: 32px; border-radius: 20px; display: inline-block;"></div>
                  <div class="skeleton" style="width: 80px; height: 32px; border-radius: 20px; display: inline-block;"></div>
                  <div class="skeleton" style="width: 70px; height: 32px; border-radius: 20px; display: inline-block;"></div>
                </div>
              </div>
            </div>
          </div>

          <div class="list-container">
            <div class="skeleton skeleton-featured"></div>
            ${Array(8).fill(0).map(() => `
              <div class="skeleton-row" style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-md);">
                <div class="skeleton" style="width: 45%; height: 22px; border-radius: 3px;"></div>
                <div class="skeleton" style="width: 45px; height: 22px; border-radius: 3px;"></div>
              </div>
            `).join('')}
          </div>
        </section>
      </div>
    `;
    
    if (!isPrerendered) {
      container.innerHTML = unwrapSafeHTML(skeletonHtml);
    }
    
    // Fetch published poems via shared store
    let poems = [];
    let error = null;
    try {
      poems = await getPublishedPoems();
    } catch (err) {
      error = err;
    }
    if (signal?.aborted) return;

    if (error) {
      console.error(error);
      import('../utils/error-reporter.js')
        .then(({ reportError }) => reportError(error, {
          category: 'firestore',
          severity: 'error',
          route_or_task: '/',
          context: { action: 'home_getPublishedPoems' }
        }))
        .catch(() => {});
      if (isPrerendered) {
        container.removeAttribute('data-prerendered');
        return;
      }
      container.innerHTML = `
        <div class="empty-state fade-in">
          <p class="empty-state-label">!</p>
          <h2 class="empty-state-title">Algo deu errado.</h2>
          <p class="empty-state-desc">Não foi possível carregar os poemas. Tente recarregar a página.</p>
        </div>
      `;
      return;
    }
    
    if (!poems || poems.length === 0) {
      if (isPrerendered) {
        container.removeAttribute('data-prerendered');
        return;
      }
      container.innerHTML = `
        <div class="empty-state fade-in">
          <p class="empty-state-label">—</p>
          <h2 class="empty-state-title">O silêncio ainda impera.</h2>
          <p class="empty-state-desc">Nenhum poema publicado no momento.</p>
        </div>
      `;
      return;
    }
    
    // Collect and count tags (unifying sentiments)
    const tagCounts = {};
    const sentimentSlugMap = new Map();
    poems.forEach(p => {
      (p.tags || []).forEach(t => {
        const normalized = formatTag(t);
        if (normalized) {
          tagCounts[normalized] = (tagCounts[normalized] || 0) + 1;
        }
        const slug = slugifyTag(t);
        if (slug) {
          if (!sentimentSlugMap.has(slug)) {
            sentimentSlugMap.set(slug, {
              slug,
              name: getSentimentName(slug, normalized || formatTag(t)),
              count: 0
            });
          }
          sentimentSlugMap.get(slug).count += 1;
        }
      });
    });

    const qualifyingSentiments = Array.from(sentimentSlugMap.values())
      .filter(s => s.count >= 3)
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    // Sort tags by frequency and take top 5
    let topTags = Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(entry => entry[0]);

    // If there's an active tag and it's not in the top 5, add it to the menu (for legacy support if needed)
    tags.forEach(tag => {
      if (!topTags.includes(tag)) topTags.push(tag);
    });
    
    topTags.sort();

    // Filter poems
    let displayPoems = poems;
    if (tags.length > 0) {
      displayPoems = displayPoems.filter(p => 
        p.tags && p.tags.some(t => {
          const normalized = normalizeTag(t).toLowerCase();
          return tags.some(at => at.toLowerCase() === normalized);
        })
      );
    }

    if (activeCols.length > 0) {
      displayPoems = displayPoems.filter(p => 
        p.collection_slugs && p.collection_slugs.some(slug => activeCols.includes(slug))
      );
    }

    // Poem of the Day Logic (only show when not filtering by tag)
    const podPoem = getPoemOfDay(poems);
    
    // Remove POD from the list to avoid repetition if we are showing all
    if (!isFiltering && podPoem) {
      displayPoems = displayPoems.filter(p => p.id !== podPoem.id);
    }

    let currentLimit = parseInt(sessionStorage.getItem('home_poem_limit'), 10) || 20;

    const renderPagination = (total, limit, isSearchActive) => {
      if (isSearchActive || total === 0) return '';
      
      const showing = Math.min(limit, total);
      if (showing >= total) {
        return `<p class="pagination-status" style="text-align: center; color: var(--text-muted); font-size: 0.85rem; margin-top: var(--space-lg);">Mostrando ${total} de ${total}</p>`;
      }
      return `
        <div class="pagination-controls" style="display: flex; flex-direction: column; align-items: center; gap: var(--space-md); margin-top: var(--space-xl);">
          <button id="load-more-btn" class="btn-secondary">Carregar mais poemas</button>
          <p class="pagination-status" style="color: var(--text-muted); font-size: 0.85rem; margin: 0;">Mostrando ${showing} de ${total}</p>
        </div>
      `;
    };

    // Helper to render the poem list
    const renderPoemList = (items, isSearchActive = false, searchTerm = '', limit = null) => {
      if (items.length === 0) {
        return `
          <p class="search-empty-msg">
            Nenhum poema encontrado${searchTerm ? ` para "<strong>${escapeHtml(searchTerm)}</strong>"` : ''}.
          </p>
        `;
      }

      const itemsToRender = limit && !isSearchActive ? items.slice(0, limit) : items;
      const favSlugs = getFavoriteSlugs();
      let lastYear = null;
      let html = '';

      itemsToRender.forEach((poem, index) => {
        const isFav = favSlugs.has(poem.slug) || (poem.id && favSlugs.has(poem.id));
        const favBadge = isFav ? ' <span class="favorite-badge" aria-label="Poema favoritado" title="Poema favoritado">🔖</span>' : '';
        const hasAudio = Boolean(poem.audio_url && String(poem.audio_url).trim());
        const audioBadge = hasAudio ? ' <span class="audio-badge" aria-label="Com narração em áudio" title="Com narração em áudio">🔊</span>' : '';
        const year = new Date(poem.published_at).getFullYear();
        const dateStr = new Date(poem.published_at).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
        
        // Show featured only if NOT searching, NOT filtering, and it's the first one
        if (!isSearchActive && !isFiltering && index === 0) {
          const rawExcerpt = poem.excerpt || stripHtml(poem.content || '').replace(/\s+/g, ' ').trim().slice(0, 160) + '...';
          html += `
          <article class="poem-featured fade-in">
            <a href="${BASE_URL}poema/${poem.slug}/" data-link>
              <h2 class="featured-title">${escapeHtml(poem.title)}${favBadge}${audioBadge}</h2>
              <div class="featured-excerpt">${escapeHtml(rawExcerpt)}</div>
              <div class="featured-meta">
                <span>${dateStr}</span>
              </div>
            </a>
            <div class="featured-actions" style="display: flex; gap: 1rem; margin-top: 1rem;">
              <button class="featured-share-btn btn-secondary btn-sm" data-platform="whatsapp" data-slug="${escapeHtml(poem.slug)}" data-title="${escapeHtml(poem.title)}">WhatsApp</button>
              <button class="featured-share-btn btn-secondary btn-sm" data-platform="twitter" data-slug="${escapeHtml(poem.slug)}" data-title="${escapeHtml(poem.title)}">X (Twitter)</button>
            </div>
            <div class="featured-separator"></div>
          </article>
          `;
          lastYear = year;
        } else {
          if (lastYear !== year) {
            html += `<h3 class="year-separator" style="font-family: var(--font-display); font-size: 1.5rem; color: var(--text-muted); margin: var(--space-xl) 0 var(--space-md) 0; border-bottom: 1px solid var(--border-subtle); padding-bottom: var(--space-xs);">${year}</h3>`;
            lastYear = year;
          }
          html += `
          <article class="poem-row fade-in">
            <a href="${BASE_URL}poema/${poem.slug}/" data-link class="poem-row-link">
              <h3 class="poem-row-title">${escapeHtml(poem.title)}${favBadge}${audioBadge}</h3>
              <span class="poem-row-year">${year}</span>
            </a>
          </article>
          `;
        }
      });
      return html;
    };

    const renderArchiveIndex = () => {
      if (isFiltering || poems.length === 0) return '';
      return `
        <details class="home-archive-index" style="margin-top: var(--space-2xl); border-top: 1px solid var(--border-subtle); padding-top: var(--space-lg);">
          <summary style="cursor: pointer; font-family: var(--font-ui); font-size: 0.9rem; color: var(--text-muted); text-align: center; list-style: none;">
            Explorar índice completo do acervo (${poems.length} poemas${qualifyingSentiments.length > 0 ? ` e ${qualifyingSentiments.length} sentimentos` : ''})
          </summary>
          <div class="archive-index-body" style="margin-top: var(--space-lg);">
            <div style="text-align: center; margin-bottom: var(--space-lg);">
              <a href="${BASE_URL}arquivo/" data-link class="btn-secondary" style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.9rem; padding: 6px 16px; border-radius: 20px;">
                📅 Ver linha do tempo completa e marcos da obra →
              </a>
            </div>
            ${qualifyingSentiments.length > 0 ? `
            <div class="archive-sentiments-block" style="margin-bottom: var(--space-xl);">
              <h2 style="font-family: var(--font-display); font-size: 1.2rem; margin-bottom: var(--space-sm);">Sentimentos e Temas</h2>
              <div style="display: flex; flex-wrap: wrap; gap: 0.5rem;">
                <a href="${BASE_URL}sentimentos/" data-link class="filter-chip">Todos os sentimentos</a>
                ${qualifyingSentiments.map(s => `<a href="${BASE_URL}sentimento/${escapeHtml(s.slug)}/" data-link class="filter-chip">${escapeHtml(s.name)} (${s.count})</a>`).join('')}
              </div>
            </div>
            ` : ''}
            <div class="archive-poems-block">
              <h2 style="font-family: var(--font-display); font-size: 1.2rem; margin-bottom: var(--space-sm);">Todos os Poemas Publicados</h2>
              <ul style="list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 0.5rem 1rem; padding: 0;">
                ${poems.map(p => `<li><a href="${BASE_URL}poema/${escapeHtml(p.slug)}/" data-link style="font-size: 0.9rem; color: var(--text-secondary);">${escapeHtml(p.title)}</a></li>`).join('')}
              </ul>
            </div>
          </div>
        </details>
      `;
    };
    
    const podExcerpt = podPoem ? (podPoem.excerpt || stripHtml(podPoem.content || '').replace(/\s+/g, ' ').trim().slice(0, 160) + '...') : '';
    const favSlugs = getFavoriteSlugs();
    const podIsFav = podPoem && (favSlugs.has(podPoem.slug) || (podPoem.id && favSlugs.has(podPoem.id)));
    const podFavBadge = podIsFav ? ' <span class="favorite-badge" aria-label="Poema favoritado" title="Poema favoritado">🔖</span>' : '';
    const podHasAudio = Boolean(podPoem && podPoem.audio_url && String(podPoem.audio_url).trim());
    const podAudioBadge = podHasAudio ? ' <span class="audio-badge" aria-label="Com narração em áudio" title="Com narração em áudio">🔊</span>' : '';

    let mostReadHtml = '';
    if (!isFiltering) {
      const rawMostRead = await getClientMostReadItems(BASE_URL);
      if (signal?.aborted) return;
      const mostReadPoems = filterPublishedMostRead(rawMostRead, poems, MOST_READ_LIMIT, { allowMissingStatus: true });
      mostReadHtml = renderMostReadMarkup(mostReadPoems, { baseUrl: BASE_URL, favoriteSlugs: favSlugs });
    }

    // Bloco "Continuar lendo" (RF01–RF04, RNF01, RNF02) — só no cliente, sem filtragem ativa
    const continueReadingResult = !isFiltering ? buildContinueReadingHtml(poems, BASE_URL) : { html: '' };
    const continueReadingHtml = continueReadingResult.html;

    container.innerHTML = unwrapSafeHTML(`
      <div class="home-layout">
        ${heroHtml}
        ${!isFiltering && podPoem ? `
        <section class="poem-of-day fade-in">
          <p class="pod-label">— poema do dia —</p>
          <a href="${BASE_URL}poema/${podPoem.slug}/" data-link class="pod-link">
            <h2 class="pod-title">${escapeHtml(podPoem.title)}${podFavBadge}${podAudioBadge}</h2>
            <p class="pod-excerpt">${escapeHtml(podExcerpt)}</p>
          </a>
        </section>
        ` : ''}

        ${continueReadingHtml}

        ${mostReadHtml}

        <section class="poems-list fade-in" style="padding-top: var(--space-xl);">
          <div class="discovery-filters" style="margin-bottom: var(--space-xl);">
            ${filterChips.render(tags)}
            <div style="margin-top: var(--space-xs); text-align: right;">
              <a href="${BASE_URL}sentimentos/" data-link style="font-size: 0.85rem; color: var(--text-muted); text-decoration: underline;">Ver todos os sentimentos →</a>
            </div>
          </div>
          
          ${isFiltering ? `<h2 style="font-family: var(--font-display); font-size: 1.5rem; margin-bottom: var(--space-lg); color: var(--text-primary); text-align: center; opacity: 0.7;">Resultados filtrados</h2>` : ''}
          
          <div class="list-container">
            ${renderPoemList(displayPoems, false, '', currentLimit)}
          </div>
          <div class="pagination-container">
            ${renderPagination(displayPoems.length, currentLimit, false)}
          </div>
          <div class="random-home-container">
            <button id="random-home-btn" class="random-home-link">→ Poema aleatório</button>
          </div>
          ${renderArchiveIndex()}
        </section>
        
        ${newsletter.render()}
      </div>
    `);

    container.removeAttribute('data-prerendered');
    
    newsletter.init();

    // Setup do botão "Dispensar" do bloco "Continuar lendo" (RF03/CA03)
    const dismissBtn = container.querySelector('#continue-reading-dismiss-btn');
    if (dismissBtn) {
      dismissBtn.addEventListener('click', () => {
        try {
          localStorage.setItem(CONTINUE_READING_DISMISSED_KEY, 'true');
        } catch (_) {}
        const block = container.querySelector('#continue-reading-block');
        if (block) block.remove();
      });
    }

    // Ocultar bloco "Continuar lendo" durante busca (como POD e Most Read)
    const continueReadingBlock = container.querySelector('#continue-reading-block');
    await filterChips.init(container, tags, poems, { signal });
    if (signal?.aborted) return;

    // Setup Event Listeners for featured share
    const setupFeaturedShare = () => {
      container.querySelectorAll('.featured-share-btn').forEach(btn => {
        // Remove old listener to avoid duplicates if re-rendered
        const newBtn = btn.cloneNode(true);
        btn.parentNode.replaceChild(newBtn, btn);
        
        newBtn.addEventListener('click', (e) => {
          e.preventDefault();
          const { platform, slug, title } = newBtn.dataset;
          const shareUrl = `${window.location.origin}${import.meta.env.BASE_URL}poema/${slug}`;
          const shareText = `Leia "${title}", de Natanael Fernando Gatti Brentano:`;
          
          let url = '';
          if (platform === 'whatsapp') url = `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText + ' ' + shareUrl)}`;
          if (platform === 'twitter') url = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(shareUrl)}`;
          window.open(url, '_blank', 'noopener,noreferrer');
        });
      });
    };
    setupFeaturedShare();

    // Setup pagination
    const setupPagination = () => {
      const loadMoreBtn = container.querySelector('#load-more-btn');
      if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => {
          currentLimit += 20;
          sessionStorage.setItem('home_poem_limit', currentLimit);
          
          const listContainer = container.querySelector('.list-container');
          const paginationContainer = container.querySelector('.pagination-container');
          
          if (listContainer) {
            listContainer.innerHTML = unwrapSafeHTML(renderPoemList(displayPoems, false, '', currentLimit));
            setupFeaturedShare(); // Re-attach share events if featured poem was re-rendered
          }
          if (paginationContainer) {
            paginationContainer.innerHTML = unwrapSafeHTML(renderPagination(displayPoems.length, currentLimit, false));
            setupPagination(); // re-attach event listener
          }

          // Focus on the first newly loaded item
          const newItems = listContainer.querySelectorAll('.poem-row-link, .poem-featured a');
          const focusIndex = currentLimit - 20;
          if (newItems[focusIndex]) {
            newItems[focusIndex].focus();
          }
        });
      }
    };
    setupPagination();

    const handleGlobalSearch = (e) => {
      const { query, results } = e.detail;
      const searchTerm = query;
      const listContainer = container.querySelector('.list-container');
      const paginationContainer = container.querySelector('.pagination-container');

      const isSearchActive = searchTerm.length > 0;

      if (listContainer) {
        const poemsToShow = results || displayPoems;
        listContainer.innerHTML = unwrapSafeHTML(renderPoemList(poemsToShow, isSearchActive, searchTerm, currentLimit));
        setupFeaturedShare();
      }
      
      if (paginationContainer) {
        const poemsToShow = results || displayPoems;
        paginationContainer.innerHTML = unwrapSafeHTML(renderPagination(poemsToShow.length, currentLimit, isSearchActive));
        setupPagination();
      }
      
      // Hide POD, Most Read and Hero when searching
      const podSection = container.querySelector('.poem-of-day');
      const mostReadSection = container.querySelector('.most-read');
      const heroSection = container.querySelector('.home-hero') || container.querySelector('.hero-section');
      if (searchTerm.length > 0) {
        if (podSection) podSection.style.display = 'none';
        if (mostReadSection) mostReadSection.style.display = 'none';
        if (heroSection) heroSection.style.display = 'none';
        if (continueReadingBlock) continueReadingBlock.style.display = 'none';
      } else {
        if (podSection) podSection.style.display = 'block';
        if (mostReadSection) mostReadSection.style.display = '';
        if (heroSection) heroSection.style.display = 'block';
        if (continueReadingBlock) continueReadingBlock.style.display = '';
      }
    };

    window.addEventListener('global-search', handleGlobalSearch);
    
    // Parallax logic on scroll for POD & Featured title
    let handleHomeScroll = null;
    const podTitle = container.querySelector('.pod-title');
    const featuredTitle = container.querySelector('.featured-title');
    
    if (podTitle || featuredTitle) {
      handleHomeScroll = () => {
        const scrollTop = window.scrollY;
        if (podTitle) {
          const offset = Math.min(20, scrollTop * 0.12);
          podTitle.style.transform = `translateY(${offset}px)`;
        }
        if (featuredTitle) {
          const offset = Math.min(20, scrollTop * 0.08);
          featuredTitle.style.transform = `translateY(${offset}px)`;
        }
      };
      window.addEventListener('scroll', handleHomeScroll, { passive: true });
    }

    this.cleanup = () => {
      window.removeEventListener('global-search', handleGlobalSearch);
      if (handleHomeScroll) {
        window.removeEventListener('scroll', handleHomeScroll);
      }
    };

    // Random Poem logic
    const randomHomeBtn = container.querySelector('#random-home-btn');
    randomHomeBtn?.addEventListener('click', (e) => {
      getRandomPoem(e);
    });

    if (
      params.q ||
      searchParams.has('q') ||
      searchParams.has('col') ||
      searchParams.has('sent') ||
      searchParams.has('tam') ||
      searchParams.has('audio')
    ) {
      import('../components/search-overlay.js').then(({ searchOverlay }) => {
        if (signal?.aborted) return;
        searchOverlay.open(params.q ?? null);
      });
    }
  }
};
