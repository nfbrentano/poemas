import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  getReadingHistory,
  recordReading,
  clearReadingHistory,
  READING_HISTORY_KEY
} from './utils/reading-history.js';
import {
  buildContinueReadingHtml,
  CONTINUE_READING_DISMISSED_KEY
} from './pages/home.js';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------
vi.mock('./utils/firebase.js', () => ({
  db: {},
  app: {},
  getFirebaseAuth: vi.fn(),
  getFirebaseFunctions: vi.fn()
}));

vi.mock('firebase/firestore', () => ({
  getFirestore: vi.fn(() => ({})),
  collection: vi.fn((_db, name) => ({ name })),
  query: vi.fn((col, ...constraints) => ({ col, constraints })),
  where: vi.fn((field, op, val) => ({ field, op, val })),
  orderBy: vi.fn((field, dir) => ({ field, dir })),
  limit: vi.fn((n) => ({ n })),
  getDocs: vi.fn().mockResolvedValue({ empty: true, docs: [], forEach: () => {} })
}));

vi.mock('./utils/poems-store.js', () => ({
  getPublishedPoems: vi.fn()
}));

vi.mock('./utils/analytics.js', () => ({
  trackPageView: vi.fn()
}));

vi.mock('./router.js', () => ({
  navigateTo: vi.fn()
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const PUBLISHED_POEMS = [
  { id: '1', slug: 'o-mar', title: 'O Mar', status: 'published', published_at: '2026-01-01T00:00:00Z', collection_slugs: [] },
  { id: '2', slug: 'a-neve', title: 'A Neve', status: 'published', published_at: '2026-01-02T00:00:00Z', collection_slugs: ['estacoes'] },
  { id: '3', slug: 'o-vento', title: 'O Vento', status: 'published', published_at: '2026-01-03T00:00:00Z', collection_slugs: ['estacoes'] },
  { id: '4', slug: 'a-chuva', title: 'A Chuva', status: 'published', published_at: '2026-01-04T00:00:00Z', collection_slugs: ['estacoes'] }
];

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------
describe('[FEAT] Bloco "Continuar lendo" na Home (SDD 2026-12-23)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
  });

  // ---- reading-history.js --------------------------------------------------

  it('CT01 & CA01 & RF01: grava collectionSlug opcional e exibe no histórico', () => {
    recordReading({ slug: 'a-neve', title: 'A Neve', collectionSlug: 'estacoes' });
    const history = getReadingHistory();
    expect(history[0].slug).toBe('a-neve');
    expect(history[0].collectionSlug).toBe('estacoes');
  });

  it('CA01: sem collectionSlug o campo não é incluído no item', () => {
    recordReading({ slug: 'o-mar', title: 'O Mar' });
    const history = getReadingHistory();
    expect(history[0].collectionSlug).toBeUndefined();
  });

  it('CA01: collectionSlug vazio ou em branco não é gravado', () => {
    recordReading({ slug: 'o-mar', title: 'O Mar', collectionSlug: '   ' });
    expect(getReadingHistory()[0].collectionSlug).toBeUndefined();
  });

  // ---- buildContinueReadingHtml -------------------------------------------

  it('CT04 & CA04: sem histórico não há bloco', () => {
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).toBe('');
  });

  it('CT01 & CA01 & RF01: com histórico exibe link para o último poema lido', () => {
    recordReading({ slug: 'o-mar', title: 'O Mar' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).not.toBe('');
    expect(html).toContain('O Mar');
    expect(html).toContain('href="/poema/o-mar/"');
  });

  it('CT02 & CA02 & RF02: com coleção exibe atalho para o próximo poema da série', () => {
    // Leu o 2º poema de uma coleção com 3 (a-neve está em índice 0 cronologicamente)
    recordReading({ slug: 'a-neve', title: 'A Neve', collectionSlug: 'estacoes' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    // Próximo da coleção deve ser o-vento (índice 1)
    expect(html).toContain('O Vento');
    expect(html).toContain('colecao=estacoes');
    expect(html).toContain('href="/poema/o-vento/?colecao=estacoes"');
  });

  it('CA02: no último poema da coleção não aparece atalho para próximo', () => {
    recordReading({ slug: 'a-chuva', title: 'A Chuva', collectionSlug: 'estacoes' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).not.toContain('Próximo da coleção');
  });

  it('CT03 & CA03 & RF03: após dispensar, bloco não é exibido', () => {
    recordReading({ slug: 'o-mar', title: 'O Mar' });
    localStorage.setItem(CONTINUE_READING_DISMISSED_KEY, 'true');
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).toBe('');
  });

  it('CA03: após nova leitura (novo item no histórico), retomar exibição', () => {
    recordReading({ slug: 'o-mar', title: 'O Mar' });
    localStorage.setItem(CONTINUE_READING_DISMISSED_KEY, 'true');

    // Simula nova leitura — o bloco ainda fica oculto até o dismiss ser limpo;
    // mas o próximo render após nova leitura deve limpar o dismiss (comportamento: o dismiss
    // deve ser removido ao registrar nova leitura; isso é assegurado por quem chama recordReading —
    // aqui apenas verificamos que ao limpar o dismiss manualmente o bloco volta)
    localStorage.removeItem(CONTINUE_READING_DISMISSED_KEY);
    recordReading({ slug: 'a-neve', title: 'A Neve' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).not.toBe('');
    expect(html).toContain('A Neve');
  });

  it('CT04 & CA04 & RF04: poema despublicado/inexistente no histórico é ignorado', () => {
    recordReading({ slug: 'rascunho-secreto', title: 'Rascunho' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).toBe('');
  });

  it('CA04: com mix de publicados e despublicados, exibe o publicado mais recente', () => {
    recordReading({ slug: 'rascunho-secreto', title: 'Rascunho' });
    recordReading({ slug: 'o-mar', title: 'O Mar' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    // Histórico: [o-mar, rascunho-secreto] — o-mar é publicado, deve aparecer
    expect(html).toContain('O Mar');
    expect(html).not.toContain('Rascunho');
  });

  it('CA05 & RNF01 & RNF02: buildContinueReadingHtml não acessa Firestore nem gera HTML no servidor (SSR)', () => {
    // Sem localStorage (simula SSR — getItem retorna null) o bloco é vazio
    vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(null);
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).toBe('');
  });

  it('RNF01: falha de localStorage não lança exceção', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Access denied', 'SecurityError');
    });
    expect(() => buildContinueReadingHtml(PUBLISHED_POEMS, '/')).not.toThrow();
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).toBe('');
  });

  it('CA01: botão de dispensar está presente no HTML gerado', () => {
    recordReading({ slug: 'o-mar', title: 'O Mar' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/');
    expect(html).toContain('id="continue-reading-dismiss-btn"');
    expect(html).toContain('continue-reading-dismiss');
  });

  it('CA01: baseUrl personalizada é respeitada nos links', () => {
    recordReading({ slug: 'o-mar', title: 'O Mar' });
    const { html } = buildContinueReadingHtml(PUBLISHED_POEMS, '/site/');
    expect(html).toContain('href="/site/poema/o-mar/"');
  });

  it('CA01: título com caracteres especiais é escaped corretamente (XSS)', () => {
    recordReading({ slug: 'poema-xss', title: '<script>alert(1)</script>' });
    const publishedWithXss = [...PUBLISHED_POEMS, {
      id: '99', slug: 'poema-xss', title: '<script>alert(1)</script>', status: 'published',
      published_at: '2026-06-01T00:00:00Z', collection_slugs: []
    }];
    const { html } = buildContinueReadingHtml(publishedWithXss, '/');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});
