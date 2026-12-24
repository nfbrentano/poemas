/**
 * [FIX] Navegação da SPA: busca, histórico, renderizações atrasadas e atalhos
 * (SDD/2026-12-23_fix-navegacao-spa-e-busca.md, CA01–CA08).
 * Usa o router, as páginas e a busca reais; apenas o Firebase e o acervo são simulados.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { router, navigateTo, initRouter, routes } from './router.js';
import { searchOverlay } from './components/search-overlay.js';
import { PoemComments } from './components/poem-comments.js';
import { getPublishedPoems } from './utils/poems-store.js';
import { invalidatePublishedSlugsCache } from './utils/navigation.js';

const firestore = vi.hoisted(() => ({ getDocs: vi.fn() }));

vi.mock('./utils/firebase.js', () => ({
  db: {},
  app: {},
  getFirebaseAuth: vi.fn(),
  getFirebaseFunctions: vi.fn()
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  collection: vi.fn((_db, name) => ({ name })),
  doc: vi.fn(),
  setDoc: vi.fn(),
  addDoc: vi.fn(),
  deleteDoc: vi.fn(),
  query: vi.fn((col) => col),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  getDocs: (...args) => firestore.getDocs(...args)
}));

vi.mock('./utils/poems-store.js', () => ({ getPublishedPoems: vi.fn(), invalidatePoemsCache: vi.fn() }));
vi.mock('./utils/analytics.js', () => ({ trackPageView: vi.fn() }));
vi.mock('./utils/error-reporter.js', () => ({ reportError: vi.fn() }));

const poem = (slug, title, extra = {}) => ({
  id: `id-${slug}`,
  slug,
  title,
  content: `${title} no primeiro verso\nSegundo verso`,
  status: 'published',
  published_at: '2026-01-02T00:00:00Z',
  tags: ['amor'],
  ...extra
});

const POEMS = [poem('brisa', 'Brisa'), poem('mar', 'Mar'), poem('rio', 'Rio')];
const EMPTY_SNAPSHOT = { empty: true, docs: [], forEach: () => {} };
const originalRoutes = { ...routes };

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const view = () => document.getElementById('main-content');
const nextPopState = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

async function goBack() {
  const popped = nextPopState();
  history.back();
  await popped;
  await tick(10);
}

/** Componente de rota mínimo, para observar quando o router renderiza e limpa. */
function stubRoute(pattern, name) {
  const component = {
    meta: { title: name },
    render: vi.fn(async (container, params) => {
      container.innerHTML = `<section data-page="${name}">${name} ${params.slug || ''}</section>`;
    }),
    cleanup: vi.fn()
  };
  routes[pattern] = async () => component;
  return component;
}

function setupDom() {
  document.body.innerHTML = `
    <div id="route-announcer"></div>
    <button id="opener">Buscar</button>
    <main id="main-content"></main>
  `;
}

async function openSearchFor(term) {
  await searchOverlay.open();
  const input = document.getElementById('overlay-search-input');
  input.value = term;
  searchOverlay.triggerSearch();
  return Array.from(document.querySelectorAll('.search-result-item'));
}

beforeAll(async () => {
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  // Carrega o módulo do poema uma vez, para o import dinâmico não competir com os testes
  await import('./pages/poem.js');
});

beforeEach(async () => {
  window.scrollTo = vi.fn();
  sessionStorage.clear();
  localStorage.clear();
  getPublishedPoems.mockReset();
  getPublishedPoems.mockResolvedValue(POEMS);
  firestore.getDocs.mockReset();
  firestore.getDocs.mockResolvedValue(EMPTY_SNAPSHOT);
  invalidatePublishedSlugsCache();
  searchOverlay.close(true);
  searchOverlay.overlay?.remove();
  searchOverlay.overlay = null;
  searchOverlay.allPoemsCache = null;
  setupDom();
});

afterEach(() => {
  Object.assign(routes, originalRoutes);
  delete document.startViewTransition;
  vi.useRealTimers();
});

describe('CA01 & RF01: resultado da busca abre o poema e "Voltar" retorna à Home', () => {
  it('substitui a entrada searchOpen, sem history.back()', async () => {
    const home = stubRoute('/', 'home');
    const poemRoute = stubRoute('/poema/:slug', 'poema');
    history.pushState(null, '', '/');
    initRouter();
    await tick(10);

    const [result] = await openSearchFor('mar');
    const lengthWithSearchOpen = history.length;
    const backSpy = vi.spyOn(history, 'back');

    result.click();
    await tick(20);

    expect(backSpy).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/poema/mar/');
    expect(history.length).toBe(lengthWithSearchOpen);
    expect(poemRoute.render).toHaveBeenCalledTimes(1);
    expect(view().textContent).toContain('poema mar');
    backSpy.mockRestore();

    home.render.mockClear();
    await goBack();

    expect(window.location.pathname).toBe('/');
    expect(window.location.search).toBe('');
    expect(home.render).toHaveBeenCalledTimes(1);
  });

  it('com a busca aberta pela URL, "Voltar" leva à Home sem os parâmetros', async () => {
    stubRoute('/', 'home');
    stubRoute('/poema/:slug', 'poema');
    history.pushState(null, '', '/?q=mar');
    initRouter();
    await tick(10);

    await searchOverlay.open();
    document.querySelector('.search-result-item').click();
    await tick(20);
    expect(window.location.pathname).toBe('/poema/mar/');

    await goBack();
    expect(window.location.pathname).toBe('/');
    expect(window.location.search).toBe('');
    expect(searchOverlay.overlay.classList.contains('active')).toBe(false);
  });

  it('mantém o comportamento de link em cliques com modificador', async () => {
    stubRoute('/', 'home');
    history.pushState(null, '', '/');
    initRouter();
    await tick(10);
    const [result] = await openSearchFor('mar');

    const event = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    result.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(window.location.pathname).toBe('/');
  });
});

describe('CA02 & RF02: popstate na mesma rota não re-renderiza', () => {
  it('abrir e fechar a busca mantém a página (mesmos nós, sem cleanup)', async () => {
    const page = stubRoute('/poema/:slug', 'poema');
    history.pushState(null, '', '/poema/mar/');
    initRouter();
    await tick(10);
    const content = view().firstElementChild;

    await openSearchFor('rio');
    const popped = nextPopState();
    searchOverlay.close();
    await popped;
    await tick(10);

    expect(page.render).toHaveBeenCalledTimes(1);
    expect(page.cleanup).not.toHaveBeenCalled();
    expect(view().firstElementChild).toBe(content);
  });

  it('popstate de hash (ano do arquivo, "Ir para o conteúdo") preserva o DOM; outra rota re-renderiza', async () => {
    const archive = stubRoute('/arquivo', 'arquivo');
    const about = stubRoute('/sobre', 'sobre');
    history.pushState(null, '', '/arquivo/');
    await router();

    history.pushState(null, '', '/arquivo/#ano-2020');
    await router(new PopStateEvent('popstate'));
    expect(archive.render).toHaveBeenCalledTimes(1);

    history.pushState(null, '', '/sobre/');
    await router(new PopStateEvent('popstate'));
    expect(about.render).toHaveBeenCalledTimes(1);
  });

  it('com a busca aberta por URL, fechar e reabrir não re-renderiza', async () => {
    const page = stubRoute('/', 'home');
    history.pushState(null, '', '/?q=mar');
    initRouter();
    await tick(10);

    await searchOverlay.open();
    searchOverlay.close();
    await openSearchFor('rio');
    const popped = nextPopState();
    searchOverlay.close();
    await popped;
    await tick(10);

    expect(page.render).toHaveBeenCalledTimes(1);
  });
});

describe('CA03 & RF03: renderização abandonada não escreve no DOM', () => {
  it('poema lento não sobrescreve a página aberta depois nem registra atalhos', async () => {
    const about = stubRoute('/sobre', 'sobre');
    const slow = deferred();
    getPublishedPoems.mockReturnValueOnce(slow.promise);
    const addListener = vi.spyOn(document, 'addEventListener');

    history.pushState(null, '', '/poema/mar/');
    const first = router();
    await tick();
    history.pushState(null, '', '/sobre/');
    await router();

    slow.resolve(POEMS);
    await first;
    await tick(10);

    expect(view().querySelector('[data-page="sobre"]')).not.toBeNull();
    expect(view().querySelector('#poem-body')).toBeNull();
    expect(document.title).not.toContain('Mar —');
    expect(addListener.mock.calls.map(([type]) => type)).not.toContain('keydown');
    expect(about.render).toHaveBeenCalledTimes(1);
    addListener.mockRestore();
  });

  it('entre dois poemas, só o último aparece mesmo que o primeiro responda depois', async () => {
    const slow = deferred();
    getPublishedPoems.mockReturnValueOnce(slow.promise);

    history.pushState(null, '', '/poema/brisa/');
    const first = router();
    await tick();
    history.pushState(null, '', '/poema/mar/');
    await router();

    slow.resolve(POEMS);
    await first;
    await tick(10);

    expect(view().querySelector('h1').textContent).toBe('Mar');
    expect(document.title).toBe('Mar — Natanael Fernando Gatti Brentano');
  });

  it.each([
    ['home', './pages/home.js', {}],
    ['sentimento', './pages/sentiment.js', { slug: 'amor' }],
    ['sentimentos', './pages/sentiments.js', {}],
    ['coleções', './pages/collections.js', {}],
    ['coleção', './pages/collection.js', { slug: 'amor-e-conexao' }],
    ['favoritos', './pages/favorites.js', {}],
    ['arquivo', './pages/archive.js', {}]
  ])('página %s não escreve depois de abortada', async (_name, modulePath, params) => {
    const slow = deferred();
    getPublishedPoems.mockReturnValue(slow.promise);
    const { default: page } = await import(/* @vite-ignore */ modulePath);
    const controller = new AbortController();

    const rendering = page.render(view(), params, { signal: controller.signal });
    controller.abort();
    view().innerHTML = '<p>outra página</p>';
    document.title = 'Outra página';
    const addListener = vi.spyOn(window, 'addEventListener');

    slow.resolve(POEMS);
    await rendering;

    expect(view().innerHTML).toBe('<p>outra página</p>');
    expect(document.title).toBe('Outra página');
    expect(addListener).not.toHaveBeenCalled();
    addListener.mockRestore();
    page.cleanup?.();
  });

  it('comentários pedidos por um poema não caem no seguinte', async () => {
    const slow = deferred();
    firestore.getDocs.mockReturnValueOnce(slow.promise);
    view().innerHTML = '<div id="comments-list">vazio</div>';

    PoemComments.init(view(), 'id-brisa');
    const loading = PoemComments.loadComments('id-brisa', view());
    PoemComments.init(view(), 'id-mar');
    view().innerHTML = '<div id="comments-list">notas de Mar</div>';

    slow.resolve({
      forEach: (cb) => cb({ data: () => ({ author_name: 'Ana', content: 'sobre Brisa', created_at: '2026-01-01' }) })
    });
    await loading;

    expect(view().textContent).toBe('notas de Mar');
  });
});

describe('CA04 & RF04: título da aba', () => {
  it('é o título do poema', async () => {
    history.pushState(null, '', '/poema/mar/');
    await router();

    expect(document.title).toBe('Mar — Natanael Fernando Gatti Brentano');
  });

  it.each(['/poema/nao-existe/', '/colecao/nao-existe/', '/rota-inexistente/'])('é o da página 404 em %s', async (url) => {
    history.pushState(null, '', url);
    await router();
    await tick(10);

    expect(document.title).toBe('Página não encontrada — Natanael Fernando Gatti Brentano');
    expect(document.querySelector('meta[name="robots"]').content).toContain('noindex');
  });
});

describe('CA05 & RF05: redirecionamentos não prendem o botão "Voltar"', () => {
  it('/sobre → /aleatorio → Voltar volta a /sobre', async () => {
    const about = stubRoute('/sobre', 'sobre');
    stubRoute('/poema/:slug', 'poema');
    history.pushState(null, '', '/sobre/');
    initRouter();
    await tick(10);

    navigateTo('/aleatorio');
    await vi.waitFor(() => expect(window.location.pathname).toMatch(/^\/poema\/[a-z]+\/$/));
    about.render.mockClear();

    await goBack();
    expect(window.location.pathname).toBe('/sobre/');
    expect(about.render).toHaveBeenCalledTimes(1);
  });

  it('o sorteio é descartado se o leitor navega enquanto ele carrega', async () => {
    stubRoute('/sobre', 'sobre');
    const slow = deferred();
    getPublishedPoems.mockReturnValueOnce(slow.promise);
    history.pushState(null, '', '/aleatorio');
    const random = router();
    await tick();
    navigateTo('/sobre/');

    slow.resolve(POEMS);
    await random;
    await tick(10);

    expect(window.location.pathname).toBe('/sobre/');
  });

  it.each([
    ['/info', '/sobre/'],
    ['/explore', '/colecoes/'],
    ['/tag/saudade', '/sentimento/saudade/'],
    ['/2021/02/18/um-poema/', '/poema/um-poema/']
  ])('%s substitui a entrada em vez de empilhar', async (from, to) => {
    stubRoute('/sobre', 'sobre');
    stubRoute('/colecoes', 'colecoes');
    stubRoute('/sentimento/:slug', 'sentimento');
    stubRoute('/poema/:slug', 'poema');
    history.pushState(null, '', from);
    const length = history.length;

    await router();
    await tick(10);

    expect(window.location.pathname).toBe(to);
    expect(history.length).toBe(length);
  });
});

describe('CA06 & RF06: gestos e atalhos não trocam de poema por engano', () => {
  async function openMar() {
    getPublishedPoems.mockResolvedValue([
      poem('brisa', 'Brisa'),
      poem('mar', 'Mar', { audio_url: 'https://example.com/mar.mp3' }),
      poem('rio', 'Rio')
    ]);
    history.pushState(null, '', '/poema/mar/');
    await router();
    await tick(10);
  }

  const press = (target, key, modifiers = {}) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...modifiers }));

  // Por padrão arrasta da direita para a esquerda (próximo poema)
  const swipe = (target, fromX = 300, toX = 50) => {
    const touch = (type, clientX) => {
      const event = new Event(type, { bubbles: true });
      const point = [{ clientX, clientY: 100 }];
      Object.defineProperty(event, type === 'touchstart' ? 'touches' : 'changedTouches', { value: point });
      target.dispatchEvent(event);
    };
    touch('touchstart', fromX);
    touch('touchend', toX);
  };

  it.each(['metaKey', 'ctrlKey', 'altKey'])('seta com %s é ignorada', async (modifier) => {
    await openMar();
    press(document.body, 'ArrowLeft', { [modifier]: true });
    press(document.body, 'ArrowRight', { [modifier]: true });
    expect(window.location.pathname).toBe('/poema/mar/');
  });

  it.each(['#narration-progress', '#narration-vol-slider', '#immersive-size-slider', '#narration-play-btn'])(
    'arrasto em %s não troca de poema',
    async (selector) => {
      await openMar();
      swipe(document.querySelector(selector));
      expect(window.location.pathname).toBe('/poema/mar/');
    }
  );

  it('setas em select e arrasto na folha de ajustes são ignorados', async () => {
    await openMar();
    const select = document.body.appendChild(document.createElement('select'));
    press(select, 'ArrowRight');
    swipe(document.querySelector('#poem-settings-panel .font-btn'));
    expect(window.location.pathname).toBe('/poema/mar/');
  });

  it('com a folha de ajustes ou a busca abertas, o poema não muda', async () => {
    await openMar();
    const panel = document.getElementById('poem-settings-panel');
    panel.classList.add('active');
    press(document.body, 'ArrowRight');
    swipe(document.getElementById('poem-text'));
    panel.classList.remove('active');

    await searchOverlay.open();
    press(document.body, 'ArrowRight');
    expect(window.location.pathname).toBe('/poema/mar/');
  });

  it('seta simples e arrasto sobre o texto continuam navegando', async () => {
    await openMar();
    press(document.body, 'ArrowRight');
    expect(window.location.pathname).toBe('/poema/brisa/');
    await tick(20);

    swipe(document.getElementById('poem-text'), 50, 300);
    expect(window.location.pathname).toBe('/poema/mar/');
  });
});

describe('CA07 & RF07: busca operável por teclado', () => {
  beforeEach(async () => {
    stubRoute('/', 'home');
    stubRoute('/poema/:slug', 'poema');
    history.pushState(null, '', '/');
    initRouter();
    await tick(10);
  });

  const tab = (shiftKey = false) => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    return event;
  };

  it('resultados são links com href dentro de um diálogo', async () => {
    const [result] = await openSearchFor('mar');

    expect(searchOverlay.overlay.getAttribute('role')).toBe('dialog');
    expect(searchOverlay.overlay.getAttribute('aria-modal')).toBe('true');
    expect(result.tagName).toBe('A');
    expect(result.getAttribute('href')).toBe('/poema/mar/');
    expect(result.hasAttribute('data-link')).toBe(true);
    expect(searchOverlay.getFocusableElements()).toContain(result);
  });

  it('Tab e Shift+Tab circulam sem sair do diálogo', async () => {
    await openSearchFor('mar');
    const items = searchOverlay.getFocusableElements();
    const first = items[0];
    const last = items[items.length - 1];

    last.focus();
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    expect(tab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    document.getElementById('opener').focus();
    tab();
    expect(document.activeElement).toBe(first);
  });

  it('Enter no resultado (clique do link focado) abre o poema', async () => {
    const [result] = await openSearchFor('mar');
    result.focus();
    // O navegador converte Enter num link focado em um evento de clique
    result.click();
    await tick(10);

    expect(window.location.pathname).toBe('/poema/mar/');
  });

  it('Escape fecha e devolve o foco a quem abriu', async () => {
    const opener = document.getElementById('opener');
    opener.focus();
    await openSearchFor('mar');
    document.getElementById('overlay-search-input').focus();

    const popped = nextPopState();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await popped;

    expect(document.activeElement).toBe(opener);
  });
});

describe('CA08 & RF08: carregamento fora da transição de visualização', () => {
  it.each([
    ['o código da rota demora', () => { routes['/sobre'] = () => new Promise(() => {}); }],
    ['os dados demoram antes de a página escrever', () => {
      routes['/sobre'] = async () => ({ render: () => new Promise(() => {}), meta: {} });
    }]
  ])('mostra o esqueleto em até 200ms quando %s', async (_case, arrange) => {
    stubRoute('/', 'home');
    arrange();
    history.pushState(null, '', '/');
    await router();

    vi.useFakeTimers();
    history.pushState(null, '', '/sobre/');
    router();
    await vi.advanceTimersByTimeAsync(199);

    expect(view().querySelector('.route-skeleton')).not.toBeNull();
    expect(view().querySelector('[data-page="home"]')).toBeNull();
  });

  it('o callback da transição só troca o DOM, sem esperar os dados', async () => {
    const data = deferred();
    routes['/sobre'] = async () => ({
      meta: {},
      render: async (container) => {
        container.innerHTML = '<p>esqueleto</p>';
        await data.promise;
        container.innerHTML = '<p>conteúdo</p>';
      }
    });
    const callbackResults = [];
    document.startViewTransition = (callback) => {
      callbackResults.push(callback());
      return { updateCallbackDone: Promise.resolve(), ready: Promise.resolve(), finished: Promise.resolve() };
    };

    history.pushState(null, '', '/sobre/');
    const rendering = router();
    await tick(10);

    expect(callbackResults).toEqual([undefined]);
    expect(view().textContent).toBe('esqueleto');
    data.resolve();
    await rendering;
    expect(view().textContent).toBe('conteúdo');
  });
});
