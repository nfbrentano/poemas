import { describe, it, expect, vi, beforeEach } from 'vitest';

const fs = vi.hoisted(() => ({
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  getCountFromServer: vi.fn(),
  batches: []
}));

vi.mock('firebase/firestore', () => ({
  collection: (_db, name) => name,
  doc: (_db, col, id) => `${col}/${id}`,
  query: (col, ...constraints) => ({ col, constraints }),
  where: (...args) => ['where', ...args],
  orderBy: (...args) => ['orderBy', ...args],
  limit: (n) => ['limit', n],
  startAfter: (cursor) => ['startAfter', cursor],
  getDocs: fs.getDocs,
  getDoc: fs.getDoc,
  getCountFromServer: fs.getCountFromServer,
  setDoc: vi.fn(),
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  writeBatch: () => {
    const batch = { updates: [], update: (ref, data) => batch.updates.push([ref, data]), commit: vi.fn(async () => {}) };
    fs.batches.push(batch);
    return batch;
  }
}));
vi.mock('./utils/firebase.js', () => ({ db: {}, getFirebaseAuth: vi.fn(), getFirebaseStorage: vi.fn(), getFirebaseFunctions: vi.fn() }));
vi.mock('./utils/poems-store.js', () => ({ invalidatePoemsCache: vi.fn(), getPublishedPoems: vi.fn(async () => []) }));
vi.mock('./router.js', () => ({ navigateTo: vi.fn() }));

const { listDocs, countDocs, renameCollectionSlug } = await import('./pages/admin/data.js');

const snap = (items) => {
  const docs = items.map(({ id, ...data }) => ({ id, data: () => data }));
  return { empty: docs.length === 0, docs, forEach: (cb) => docs.forEach(cb) };
};

beforeEach(() => {
  vi.clearAllMocks();
  fs.batches.length = 0;
});

describe('data.js: paginação e contagem', () => {
  it('pede um documento a mais para saber se há próxima página', async () => {
    fs.getDocs.mockResolvedValue(snap([{ id: 'a' }, { id: 'b' }, { id: 'c' }]));
    const result = await listDocs('error_logs', { orderBy: ['created_at', 'desc'], limit: 2, after: 'cur', paged: true });

    expect(fs.getDocs.mock.calls[0][0].constraints).toEqual([['orderBy', 'created_at', 'desc'], ['startAfter', 'cur'], ['limit', 3]]);
    expect(result.data.map(d => d.id)).toEqual(['a', 'b']);
    expect(result.hasMore).toBe(true);
    expect(result.cursor.id).toBe('b');
  });

  it('conta no servidor sem baixar documentos', async () => {
    fs.getCountFromServer.mockResolvedValue({ data: () => ({ count: 42 }) });
    expect(await countDocs('subscribers', { where: [['active', '==', true]] })).toEqual({ data: 42, error: null });
    expect(fs.getDocs).not.toHaveBeenCalled();
  });
});

describe('CA04: nenhum poema mantém o slug antigo', () => {
  it('troca o slug em todos os poemas e grava a coleção no mesmo batch', async () => {
    fs.getDocs.mockResolvedValue(snap([
      { id: 'p1', collection_slugs: ['mar', 'ceu'] },
      { id: 'p2', collection_slugs: ['mar'] }
    ]));

    const { error } = await renameCollectionSlug('c1', { slug: 'oceano' }, 'mar');

    expect(error).toBeNull();
    expect(fs.getDocs.mock.calls[0][0].constraints).toEqual([['where', 'collection_slugs', 'array-contains', 'mar']]);
    expect(fs.batches).toHaveLength(1);
    expect(fs.batches[0].updates.map(([ref, data]) => [ref, data.collection_slugs ?? data.slug])).toEqual([
      ['poems/p1', ['oceano', 'ceu']],
      ['poems/p2', ['oceano']],
      ['collections/c1', 'oceano']
    ]);
  });

  it('divide em lotes, com a coleção no último', async () => {
    fs.getDocs.mockResolvedValue(snap(Array.from({ length: 451 }, (_, i) => ({ id: `p${i}`, collection_slugs: ['mar'] }))));
    await renameCollectionSlug('c1', { slug: 'oceano' }, 'mar');

    expect(fs.batches.map(b => b.updates.length)).toEqual([450, 2]);
    expect(fs.batches[1].updates.at(-1)[0]).toBe('collections/c1');
  });

  it.each([
    ['antigo', 'Novo nome'],
    ['oculta', null]
  ])('página pública do slug %s', async (kind, expected) => {
    const doc = kind === 'antigo'
      ? { id: 'c1', name: 'Novo nome', slug: 'novo', previous_slugs: ['antigo'] }
      : { id: 'c2', name: 'Secreta', slug: 'oculta', hidden: true };
    fs.getDocs.mockImplementation(async (q) => {
      if (q === 'collections') return snap([doc]); // listagem completa (sem filtro)
      if (q.col === 'collections') return snap(q.constraints[0][3] === doc.slug ? [doc] : []);
      return snap([]);
    });
    const { collection } = await import('./pages/collection.js');
    const container = document.createElement('div');

    await collection.render(container, { slug: kind });

    if (expected) expect(container.textContent).toContain(expected);
    else expect(container.querySelector('.not-found-page')).not.toBeNull();
  });
});

describe('CA05: estatísticas avisam o corte', () => {
  it('total contado no servidor e aviso quando passa de 5.000', async () => {
    fs.getDocs.mockResolvedValue(snap(Array.from({ length: 5000 }, (_, i) => ({ id: `v${i}`, created_at: new Date().toISOString(), page: '/' }))));
    fs.getCountFromServer.mockResolvedValue({ data: () => ({ count: 12345 }) });
    const { default: analytics } = await import('./pages/analytics.js');
    const container = document.createElement('div');
    document.body.appendChild(container);

    await analytics.render(container);
    await new Promise(r => setTimeout(r, 100));

    expect(container.querySelector('#views-cut-notice').textContent).toContain('5000 acessos mais recentes de 12345');
    expect(container.querySelector('#kpi-row').textContent).toContain('12345');
  });
});

describe('RNF01: sincronização dos mais lidos respeita o orçamento de leitura', () => {
  it('lê no máximo o saldo e nada além', async () => {
    const { syncMostReadSetting } = await import('./pages/admin/most-read-sync.js');
    const getDocsFn = vi.fn(async () => ({ docs: [] }));
    const run = (readBudget) => syncMostReadSetting({
      dbInstance: {},
      poems: [{ id: 'p', slug: 'p', status: 'published' }],
      recentViews: [],
      loadedSince: '2026-12-17T00:00:00.000Z',
      readBudget,
      collectionFn: (_db, name) => name,
      queryFn: (...args) => args,
      whereFn: (...args) => args,
      orderByFn: (...args) => args,
      limitFn: (n) => ({ limit: n }),
      getDocsFn,
      docFn: () => 'doc',
      setDocFn: vi.fn()
    });

    await run(0);
    expect(getDocsFn).not.toHaveBeenCalled();

    await run(300);
    expect(getDocsFn).toHaveBeenCalledTimes(1);
    expect(getDocsFn.mock.calls[0][0].at(-1)).toEqual({ limit: 300 });
  });
});
