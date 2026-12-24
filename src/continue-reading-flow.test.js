/**
 * [FEAT] "Continuar lendo": fluxo entre a página do poema e a Home
 * (SDD/2026-12-23_feat-continuar-lendo.md, CA02, CA03, CA05).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { router } from './router.js';
import homePage, { resetMostReadClientCache } from './pages/home.js';
import { getReadingHistory, recordReading } from './utils/reading-history.js';
import { getPublishedPoems } from './utils/poems-store.js';
import { renderHomeMarkup } from '../scripts/prerender.js';

const firestore = vi.hoisted(() => ({ rows: {}, getDocs: vi.fn() }));

vi.mock('./utils/firebase.js', () => ({ db: {}, app: {}, getFirebaseAuth: vi.fn(), getFirebaseFunctions: vi.fn() }));
vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  collection: vi.fn((_db, name) => ({ name, filters: [] })),
  doc: vi.fn(),
  setDoc: vi.fn(),
  addDoc: vi.fn(),
  deleteDoc: vi.fn(),
  query: vi.fn((ref, ...filters) => ({ name: ref?.name, filters: filters.filter(Boolean) })),
  where: vi.fn((field, _op, value) => ({ field, value })),
  orderBy: vi.fn(),
  limit: vi.fn(),
  getDocs: (...args) => firestore.getDocs(...args)
}));
vi.mock('./utils/poems-store.js', () => ({ getPublishedPoems: vi.fn(), invalidatePoemsCache: vi.fn() }));
vi.mock('./utils/analytics.js', () => ({ trackPageView: vi.fn() }));
vi.mock('./utils/error-reporter.js', () => ({ reportError: vi.fn() }));

const poem = (slug, title, day) => ({
  id: `id-${slug}`, slug, title, content: `${title}\nsegundo verso`, status: 'published',
  published_at: `2026-01-0${day}T00:00:00Z`, collection_slugs: ['aguas'], tags: ['amor']
});
// Ordem cronológica: mar, rio, brisa. Ordem manual da coleção: rio, brisa, mar.
const POEMS = [poem('mar', 'Mar', 1), poem('rio', 'Rio', 2), poem('brisa', 'Brisa', 3)];

const view = () => document.getElementById('main-content');
const nextLink = () => view().querySelector('.continue-reading-next-link');

async function readPoem(slug) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  window.history.pushState(null, '', `/poema/${slug}/?colecao=aguas`);
  await router();
  await vi.advanceTimersByTimeAsync(3000);
  vi.useRealTimers();
}

async function renderHome() {
  window.history.pushState(null, '', '/');
  await homePage.render(view(), {});
}

beforeEach(() => {
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  window.scrollTo = vi.fn();
  localStorage.clear();
  sessionStorage.clear();
  resetMostReadClientCache();
  firestore.rows = {
    collections: [{ id: 'col-aguas', slug: 'aguas', name: 'Águas' }],
    collection_poems: [
      { collection_id: 'col-aguas', poem_id: 'id-rio', order: 1 },
      { collection_id: 'col-aguas', poem_id: 'id-brisa', order: 2 },
      { collection_id: 'col-aguas', poem_id: 'id-mar', order: 3 }
    ]
  };
  firestore.getDocs.mockReset();
  firestore.getDocs.mockImplementation(async (q) => {
    const rows = (firestore.rows[q?.name] || [])
      .filter(row => q.filters.every(f => !(f.field in row) || row[f.field] === f.value));
    const docs = rows.map(row => ({ id: row.id, data: () => row }));
    return { docs, empty: docs.length === 0, forEach: (cb) => docs.forEach(cb) };
  });
  getPublishedPoems.mockResolvedValue(POEMS);
  document.body.innerHTML = '<main id="main-content"></main>';
});

afterEach(() => {
  homePage.cleanup?.();
  vi.useRealTimers();
});

describe('CA02 & RF02: "Próximo da coleção" segue a ordem vista na página do poema', () => {
  it('no 2º poema aponta para o 3º da ordem manual, não para o da data', async () => {
    await readPoem('brisa');
    expect(getReadingHistory()[0]).toMatchObject({ slug: 'brisa', collectionSlug: 'aguas', nextSlug: 'mar' });

    await renderHome();
    expect(nextLink().textContent).toContain('Mar');
    expect(nextLink().getAttribute('href')).toBe('/poema/mar/?colecao=aguas');
  });

  it('no último da ordem manual o atalho não aparece', async () => {
    await readPoem('mar');

    await renderHome();
    expect(view().querySelector('#continue-reading-block')).not.toBeNull();
    expect(nextLink()).toBeNull();
  });

  it('próximo despublicado não é oferecido', async () => {
    recordReading({ slug: 'brisa', title: 'Brisa', collectionSlug: 'aguas', nextSlug: 'poema-retirado' });

    await renderHome();
    expect(nextLink()).toBeNull();
  });
});

describe('CA03 & RF03: dispensar vale até a próxima leitura', () => {
  it('some ao dispensar, continua oculto e volta depois de ler outro poema', async () => {
    recordReading({ slug: 'mar', title: 'Mar' });
    await renderHome();

    view().querySelector('#continue-reading-dismiss-btn').click();
    expect(view().querySelector('#continue-reading-block')).toBeNull();

    await renderHome();
    expect(view().querySelector('#continue-reading-block')).toBeNull();

    await readPoem('rio');
    await renderHome();
    expect(view().querySelector('.continue-reading-link').textContent).toContain('Rio');
  });
});

describe('CA05 & RNF01/RNF02: sem leitura extra, sem histórico no HTML estático e sem salto', () => {
  it('a Home faz as mesmas consultas com e sem histórico', async () => {
    await renderHome();
    const withoutHistory = firestore.getDocs.mock.calls.length;
    firestore.getDocs.mockClear();

    recordReading({ slug: 'brisa', title: 'Brisa', collectionSlug: 'aguas', nextSlug: 'mar' });
    await renderHome();

    expect(view().querySelector('#continue-reading-block')).not.toBeNull();
    expect(firestore.getDocs.mock.calls.length).toBe(withoutHistory);
  });

  it('o HTML pré-renderizado traz só o espaço vazio', () => {
    recordReading({ slug: 'mar', title: 'Mar' });

    const html = renderHomeMarkup({ poems: POEMS, podPoem: POEMS[0] });

    expect(html).toContain('<div id="continue-reading-slot"></div>');
    expect(html).not.toContain('continuar lendo');
  });

  it.each([
    ['sem histórico', null, false, []],
    ['com leitura avulsa', { slug: 'mar', title: 'Mar' }, false, ['has-reading-history']],
    ['dentro de coleção', { slug: 'mar', title: 'Mar', collectionSlug: 'aguas', nextSlug: 'rio' }, false, ['has-reading-history', 'has-reading-next']],
    ['no último da coleção', { slug: 'mar', title: 'Mar', collectionSlug: 'aguas', nextSlug: '' }, false, ['has-reading-history']],
    ['com o bloco dispensado', { slug: 'mar', title: 'Mar' }, true, []]
  ])('theme-init.js reserva o espaço antes da hidratação: %s', (_case, reading, dismissed, classes) => {
    if (reading) recordReading(reading);
    if (dismissed) localStorage.setItem('poemas_continue_reading_dismissed_v1', 'true');
    document.documentElement.className = '';
    window.matchMedia = vi.fn(() => ({ matches: false }));
    const script = fs.readFileSync(path.resolve(__dirname, '../public/theme-init.js'), 'utf-8');

    new Function(script)();

    expect([...document.documentElement.classList].filter(c => c.startsWith('has-reading'))).toEqual(classes);
    delete window.matchMedia;
  });
});
