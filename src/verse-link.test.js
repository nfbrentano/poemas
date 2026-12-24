/**
 * [FEAT] Link compartilhável para um trecho do poema
 * (SDD/2026-12-23_feat-link-compartilhavel-de-trecho.md, CA01–CA04).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { parseVerseRange, getSelectedVerseRange, buildExcerptUrl, withoutVerseParam } from './utils/verse-link.js';
import { router } from './router.js';
import { getPublishedPoems } from './utils/poems-store.js';

vi.mock('./utils/firebase.js', () => ({ db: {}, app: {}, getFirebaseAuth: vi.fn(), getFirebaseFunctions: vi.fn() }));
vi.mock('firebase/firestore', () => {
  const empty = { empty: true, docs: [], forEach: () => {} };
  return {
    getFirestore: vi.fn(() => ({})),
    collection: vi.fn(),
    doc: vi.fn(),
    setDoc: vi.fn(),
    addDoc: vi.fn(),
    deleteDoc: vi.fn(),
    query: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    getDocs: vi.fn(async () => empty)
  };
});
vi.mock('./utils/poems-store.js', () => ({ getPublishedPoems: vi.fn(), invalidatePoemsCache: vi.fn() }));
vi.mock('./utils/analytics.js', () => ({ trackPageView: vi.fn() }));
vi.mock('./utils/error-reporter.js', () => ({ reportError: vi.fn() }));

const CONTENT = 'verso um\nverso dois\nverso três\nverso quatro\n\nverso cinco\nverso seis\nverso sete';
const POEM = { id: 'id-mar', slug: 'mar', title: 'Mar', content: CONTENT, status: 'published', published_at: '2026-01-02T00:00:00Z' };

const lines = () => Array.from(document.querySelectorAll('#poem-text .line-reveal'));
const highlighted = () => lines().map((line, i) => (line.classList.contains('verse-highlight') ? i + 1 : null)).filter(Boolean);

async function openPoem(search = '') {
  window.history.pushState(null, '', `/poema/mar/${search}`);
  await router();
}

function select(fromVerse, toVerse, { toOffset } = {}) {
  const range = document.createRange();
  range.setStart(lines()[fromVerse - 1].firstChild, 0);
  const end = lines()[toVerse - 1].firstChild;
  range.setEnd(end, toOffset ?? end.length);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
  document.getElementById('poem-body').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}

beforeEach(() => {
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  window.scrollTo = vi.fn();
  localStorage.clear();
  getPublishedPoems.mockResolvedValue([POEM]);
  document.body.innerHTML = '<main id="main-content"></main>';
});

afterEach(() => {
  delete Element.prototype.scrollIntoView;
  vi.restoreAllMocks();
});

describe('CA01 & RF01/RNF01: o link do trecho leva só os números dos versos', () => {
  it('compartilhar os versos 3 a 6 pelo computador gera ?versos=3-6', async () => {
    await openPoem();
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    select(3, 6);
    document.getElementById('highlight-share-btn').click();

    const tweet = new URL(open.mock.calls[0][0]).searchParams.get('text');
    const link = tweet.split('\n').pop();
    expect(link).toBe(`${window.location.origin}/poema/mar/?versos=3-6`);
    expect(link).not.toContain('verso%20');
  });

  it('compartilhar pelo celular envia o mesmo link no campo url', async () => {
    await openPoem();
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });

    select(2, 2);
    document.getElementById('mobile-share-selection-btn').click();

    expect(share.mock.calls[0][0].url).toBe(`${window.location.origin}/poema/mar/?versos=2`);
    delete navigator.share;
  });

  it('um verso apenas tocado pela borda da seleção não entra no intervalo', async () => {
    await openPoem();
    const range = document.createRange();
    range.setStart(lines()[2].firstChild, 0);
    range.setEnd(lines()[4].firstChild, 0);

    expect(getSelectedVerseRange(range, document.getElementById('poem-body'))).toEqual({ start: 3, end: 4 });
  });

  it('buildExcerptUrl sem versos aponta para o poema inteiro', () => {
    expect(buildExcerptUrl('mar', null)).toBe(`${window.location.origin}/poema/mar/`);
  });

  it('compartilhar o poema inteiro não herda o trecho da URL', async () => {
    expect(withoutVerseParam('https://exemplo.com/poema/mar/?versos=3-6&colecao=a')).toBe('https://exemplo.com/poema/mar/?colecao=a');

    await openPoem('?versos=3-6');
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    document.querySelector('[data-platform="facebook"]').click();

    expect(open.mock.calls[0][0]).not.toContain('versos');
  });
});

describe('CA02 & RF02: abrir o link destaca e rola até o trecho', () => {
  it('versos 3 a 6 ficam destacados, visíveis e centralizados', async () => {
    await openPoem('?versos=3-6');

    expect(highlighted()).toEqual([3, 4, 5, 6]);
    expect(lines()[2].closest('.stanza').classList.contains('revealed')).toBe(true);
    expect(lines()[5].closest('.stanza').classList.contains('revealed')).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    expect(Element.prototype.scrollIntoView.mock.contexts).toContain(lines()[2]);
  });

  it('com "reduzir movimento" a rolagem não é animada', async () => {
    window.matchMedia = vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    await openPoem('?versos=7');

    expect(highlighted()).toEqual([7]);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'center' });
    delete window.matchMedia;
  });
});

describe('CA03 & RF03: parâmetro inválido abre o poema normalmente', () => {
  it.each(['999', 'abc', '6-3', '3-999', '0', '-2', '1-2-3', ''])('?versos=%s', async (value) => {
    const consoleError = vi.spyOn(console, 'error');
    await openPoem(`?versos=${value}`);

    expect(document.querySelector('#main-content h1').textContent).toBe('Mar');
    expect(highlighted()).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('parseVerseRange aceita um verso ou um intervalo dentro do poema', () => {
    expect(parseVerseRange('3', 7)).toEqual({ start: 3, end: 3 });
    expect(parseVerseRange('1-7', 7)).toEqual({ start: 1, end: 7 });
    expect(parseVerseRange(undefined, 7)).toBeNull();
  });
});

describe('CA04 & RNF02: canonical e movimento', () => {
  it('a canonical continua sem o parâmetro', async () => {
    await openPoem('?versos=3-6');

    expect(document.querySelector('link[rel="canonical"]').getAttribute('href')).toMatch(/\/poema\/mar\/$/);
  });

  it('a animação do destaque é desligada com "reduzir movimento"', () => {
    const css = fs.readFileSync(path.resolve(__dirname, 'styles/components.css'), 'utf-8');

    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.line-reveal\.verse-highlight\s*\{\s*animation: none;/);
  });

  it('o 404.html preserva ?versos ao devolver o leitor para a SPA', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../public/404.html'), 'utf-8');
    const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const stored = {};
    const fakeWindow = {
      location: { pathname: '/poema/mar/', search: '?versos=3-6', hash: '', replace: vi.fn() },
      __KNOWN_ROUTES__: ['/poema/mar']
    };

    new Function('window', 'sessionStorage', script)(fakeWindow, { setItem: (k, v) => { stored[k] = v; } });

    expect(stored.redirect).toBe('/poema/mar/?versos=3-6');
  });
});
