import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { saveDraft, loadDraft, hasDraftDifference, syncPoemCollections } from './pages/admin/editor-helpers.js';
import { enrichCollectionsWithCurated, mergeRelationsWithCurated, curatedCollections } from './data/collections.js';
import { planCollectionCurationSync } from '../scripts/curate-collections.js';

const listDocsMock = vi.fn();
const countDocsMock = vi.fn();
const getDocByIdMock = vi.fn();
const insertDocsMock = vi.fn();
const updateDocByIdMock = vi.fn();
const deleteDocByIdMock = vi.fn();
const renameMock = vi.fn();
const replaceMock = vi.fn();
const navigateToMock = vi.fn();
const syncMostReadMock = vi.fn(async () => ({ synced: true }));

vi.mock('./pages/admin/data.js', () => ({
  listDocs: (...args) => listDocsMock(...args),
  countDocs: (...args) => countDocsMock(...args),
  getDocById: (...args) => getDocByIdMock(...args),
  insertDocs: (...args) => insertDocsMock(...args),
  updateDocById: (...args) => updateDocByIdMock(...args),
  deleteDocById: (...args) => deleteDocByIdMock(...args),
  deletePoemWithRelations: vi.fn(),
  deleteCollectionWithRelations: vi.fn(),
  renameCollectionSlug: (...args) => renameMock(...args),
  replaceCollectionPoems: (...args) => replaceMock(...args),
  callFunction: vi.fn(),
  uploadFile: vi.fn(),
  getPublicFileUrl: vi.fn()
}));
vi.mock('./router.js', () => ({ navigateTo: (...args) => navigateToMock(...args) }));
vi.mock('./pages/admin/most-read-sync.js', () => ({ syncMostReadSetting: (...args) => syncMostReadMock(...args) }));

const { renderEditor } = await import('./pages/admin/editor.js');
const { renderCollections } = await import('./pages/admin/collections.js');
const { renderDashboard } = await import('./pages/admin/dashboard.js');
const { renderList } = await import('./pages/admin/list.js');
const { renderErrorLogs } = await import('./pages/admin/errors.js');
const { renderComments } = await import('./pages/admin/comments.js');
const { renderSubscribers } = await import('./pages/admin/subscribers.js');

const wait = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const AFTER_AUTOSAVE = 900;

let container;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.alert = vi.fn();
  window.confirm = vi.fn(() => true);
  document.body.innerHTML = '<div id="app"></div>';
  container = document.getElementById('app');
  listDocsMock.mockResolvedValue({ data: [], error: null });
  countDocsMock.mockResolvedValue({ data: 0, error: null });
  updateDocByIdMock.mockResolvedValue({ error: null });
  insertDocsMock.mockResolvedValue({ data: { id: 'novo' }, error: null });
  deleteDocByIdMock.mockResolvedValue({ error: null });
  renameMock.mockResolvedValue({ error: null });
  replaceMock.mockResolvedValue({ error: null });
});

afterEach(() => vi.unstubAllEnvs());

const poem = (extra = {}) => ({
  id: 'p1', title: 'Aurora', slug: 'aurora', content: 'Verso', status: 'draft', tags: [], collection_slugs: ['mar'], ...extra
});
const mar = { id: 'c1', name: 'Mar', slug: 'mar' };

function withPoem(data, byCollection = {}) {
  getDocByIdMock.mockResolvedValue({ data, error: null });
  listDocsMock.mockImplementation(async (col) => ({ data: byCollection[col] || [], error: null }));
}

const submit = async () => {
  container.querySelector('#editor-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  await wait();
};

const type = (selector, value) => {
  const el = container.querySelector(selector);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('CA01: leitura que falha bloqueia a gravação', () => {
  it.each([
    ['poems', 'o poema'],
    ['collections', 'as coleções'],
    ['collection_poems', 'os vínculos com coleções']
  ])('falha em %s mostra o erro, desabilita "Gravar" e não escreve nada', async (failing, label) => {
    const fail = { data: null, error: new Error('permission-denied') };
    getDocByIdMock.mockResolvedValue(failing === 'poems' ? fail : { data: poem(), error: null });
    listDocsMock.mockImplementation(async (col) => (col === failing ? fail : { data: [], error: null }));

    await renderEditor(container, 'p1');
    type('#poem-title', 'Outro');
    await submit();

    const alertBox = container.querySelector('#editor-load-error');
    expect(alertBox.getAttribute('role')).toBe('alert');
    expect(alertBox.textContent).toContain(label);
    expect(container.querySelector('#save-btn').disabled).toBe(true);
    expect(container.querySelector('#publish-btn')).toBeNull();
    expect(updateDocByIdMock).not.toHaveBeenCalled();
    expect(insertDocsMock).not.toHaveBeenCalled();
    await wait(AFTER_AUTOSAVE);
    expect(loadDraft('p1')).toBeNull();
  });

  it('obra nova também fica bloqueada sem a lista de coleções', async () => {
    listDocsMock.mockResolvedValue({ data: null, error: new Error('offline') });
    await renderEditor(container, null);
    expect(container.querySelector('#save-btn').disabled).toBe(true);
  });

  it('erro ao sincronizar coleções é informado e o editor é reaberto', async () => {
    withPoem(poem(), { collections: [mar] });
    insertDocsMock.mockResolvedValue({ error: new Error('quota') });
    await renderEditor(container, 'p1');

    await submit();

    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('vínculos com coleções não foram atualizados (quota)'));
    expect(navigateToMock).toHaveBeenCalledWith('/admin?view=editor&id=p1');
  });
});

describe('CA02: rascunho local pendente', () => {
  const draftData = { title: 'Aurora do rascunho', slug: 'aurora', content: 'Texto guardado', status: 'draft', tags: [] };

  async function openWithDraft(server = poem(), draft = draftData) {
    saveDraft('p1', draft);
    withPoem(server);
    await renderEditor(container, 'p1');
    return loadDraft('p1');
  }

  it('digitar antes de escolher não sobrescreve o rascunho', async () => {
    const saved = await openWithDraft();

    type('#poem-title', 'Digitado por cima');
    await wait(AFTER_AUTOSAVE);

    expect(loadDraft('p1')).toEqual(saved);
    expect(container.querySelector('#autosave-status').textContent).toContain('pausado');
  });

  it('depois de descartar, o que foi digitado volta a ser salvo', async () => {
    await openWithDraft();
    type('#poem-title', 'Digitado');
    container.querySelector('#discard-draft-btn').click();
    await wait(AFTER_AUTOSAVE);

    expect(loadDraft('p1').title).toBe('Digitado');
  });

  it('"Gravar" com o aviso aberto mantém o rascunho', async () => {
    const saved = await openWithDraft();
    await submit();

    expect(updateDocByIdMock).toHaveBeenCalled();
    expect(loadDraft('p1')).toEqual(saved);
  });

  it('um autosave atrasado não recria o rascunho depois de gravar', async () => {
    withPoem(poem());
    await renderEditor(container, 'p1');
    type('#poem-title', 'Novo título');
    await submit();
    await wait(AFTER_AUTOSAVE);

    expect(loadDraft('p1')).toBeNull();
  });

  it('oferece diferença só de áudio, data ou coleção e restaura o áudio', async () => {
    const base = poem({ collection_slugs: [] });
    await openWithDraft(base, { ...base, audio_url: 'https://example.com/a.mp3' });

    container.querySelector('#restore-draft-btn').click();

    expect(container.querySelector('#poem-audio-url').value).toBe('https://example.com/a.mp3');
    expect(container.querySelector('#audio-preview-container').style.display).toBe('flex');
    expect(container.querySelector('#remove-audio-btn').style.display).toBe('inline-block');
  });

  it('compara áudio, data, coleções e notificações', () => {
    const base = { id: 'p1', title: 'A', slug: 'a', content: 'x', status: 'scheduled', tags: [], audio_url: null, scheduled_at: '2026-12-25T12:00:00.000Z', collection_ids: ['c1', 'c2'], notify_push_on_publish: false };
    expect(hasDraftDifference(base, { ...base, collection_ids: ['c2', 'c1'], scheduled_at: '2026-12-25T12:00:30.000Z' })).toBe(false);
    expect(hasDraftDifference(base, { ...base, audio_url: 'u' })).toBe(true);
    expect(hasDraftDifference(base, { ...base, scheduled_at: '2026-12-26T12:00:00.000Z' })).toBe(true);
    expect(hasDraftDifference(base, { ...base, collection_ids: ['c1'] })).toBe(true);
    expect(hasDraftDifference(base, { ...base, notify_push_on_publish: true })).toBe(true);
    expect(hasDraftDifference(null, { audio_url: 'u' })).toBe(true);
  });

  it('avisa quando o poema no servidor é mais novo que o rascunho', async () => {
    await openWithDraft(poem({ updated_at: new Date(Date.now() + 3600 * 1000).toISOString() }));
    expect(container.querySelector('#draft-banner-text').textContent).toContain('alterado no servidor');
  });
});

describe('CA03: coleção automática continua automática', () => {
  async function orderFor(relations) {
    const insertDocs = vi.fn(async () => ({ error: null }));
    await syncPoemCollections('novo', ['c1'], {
      insertDocs,
      deleteDocById: vi.fn(),
      listDocs: async (_col, opts) => ({ data: opts.where[0][0] === 'collection_id' ? relations : [], error: null })
    });
    return insertDocs.mock.calls[0][1].order;
  }

  it('grava order null sem ordem numérica nas irmãs, e no fim da ordem manual quando há', async () => {
    expect(await orderFor([{ poem_id: 'a', order: null }, { poem_id: 'b' }])).toBeNull();
    expect(await orderFor([])).toBeNull();
    expect(await orderFor([{ poem_id: 'a', order: 2 }, { poem_id: 'b', order: null }])).toBe(3);
  });

  it('não grava se as irmãs não puderem ser lidas', async () => {
    const insertDocs = vi.fn();
    const result = await syncPoemCollections('novo', ['c1'], {
      insertDocs,
      deleteDocById: vi.fn(),
      listDocs: async (_col, opts) => (opts.where[0][0] === 'collection_id' ? { data: null, error: new Error('x') } : { data: [], error: null })
    });
    expect(result.error.message).toBe('x');
    expect(insertDocs).not.toHaveBeenCalled();
  });
});

describe('CA04: renomear e ocultar coleções', () => {
  const curated = curatedCollections[0];
  const renamed = { id: curated.id, slug: 'afetos', name: 'Afetos', previous_slugs: [curated.slug] };

  async function openForm(existing = mar) {
    getDocByIdMock.mockResolvedValue({ data: existing, error: null });
    listDocsMock.mockImplementation(async (col, opts) => {
      if (col !== 'collections') return { data: [], error: null };
      const slug = opts?.where?.[0]?.[2];
      return { data: [existing, { id: 'c2', name: 'Céu', slug: 'ceu' }].filter(c => !slug || c.slug === slug), error: null };
    });
    await renderCollections(container);
    container.querySelector('.edit-col-btn').click();
    await wait();
  }

  async function saveForm(slug, { hidden = false } = {}) {
    container.querySelector('#col-slug').value = slug;
    container.querySelector('#col-hidden').checked = hidden;
    container.querySelector('#col-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await wait();
  }

  it('renomear migra os poemas e guarda o slug antigo', async () => {
    await openForm();
    await saveForm('oceano');

    expect(renameMock).toHaveBeenCalledWith('c1', expect.objectContaining({ slug: 'oceano', previous_slugs: ['mar'] }), 'mar');
    expect(updateDocByIdMock).not.toHaveBeenCalled();
  });

  it('salvar sem trocar o slug não migra nada e grava o "ocultar"', async () => {
    await openForm();
    await saveForm('mar', { hidden: true });

    expect(renameMock).not.toHaveBeenCalled();
    expect(updateDocByIdMock).toHaveBeenCalledWith('collections', 'c1', expect.objectContaining({ hidden: true }));
  });

  it('impede slug já usado por outra coleção', async () => {
    await openForm();
    await saveForm('ceu');

    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('Já existe uma coleção'));
    expect(renameMock).not.toHaveBeenCalled();
    expect(updateDocByIdMock).not.toHaveBeenCalled();
  });

  it('coleção curada renomeada aparece uma única vez', () => {
    for (const doc of [renamed, { ...renamed, previous_slugs: undefined }]) {
      const result = enrichCollectionsWithCurated([doc]);
      expect(result.filter(c => c.id === curated.id).map(c => c.slug)).toEqual(['afetos']);
      expect(result.map(c => c.slug)).not.toContain(curated.slug);
      expect(result).toHaveLength(curatedCollections.length);
    }
    expect(enrichCollectionsWithCurated(enrichCollectionsWithCurated([renamed]))).toHaveLength(curatedCollections.length);
  });

  it('coleção oculta não aparece, e a curadoria por poema segue o slug renomeado', () => {
    expect(enrichCollectionsWithCurated([{ id: 'x', slug: curated.slug, hidden: true }]).map(c => c.slug)).not.toContain(curated.slug);

    const relations = mergeRelationsWithCurated([], [{ id: 'p', slug: 'amor-em-atos' }], [renamed]);
    expect(relations).toEqual([{ collection_id: curated.id, poem_id: 'p' }]);
  });

  it('o script de curadoria não recria a coleção antiga', () => {
    const plan = planCollectionCurationSync({
      existingCollections: [renamed],
      poems: [{ id: 'p', slug: 'amor-em-atos', collection_slugs: ['afetos'] }],
      existingRelations: [{ collection_id: curated.id, poem_id: 'p' }]
    });

    expect(plan.collectionsToCreate.map(c => c.slug)).not.toContain(curated.slug);
    expect(plan.poemsToUpdate.flatMap(p => p.collection_slugs)).not.toContain(curated.slug);
  });
});

describe('CA05 & RNF01: page_views recentes, com teto e aviso', () => {
  const views = (n) => Array.from({ length: n }, () => ({ created_at: new Date().toISOString(), poem_id: 'p1' }));

  function withViews(n, total) {
    listDocsMock.mockImplementation(async (col) => ({ data: col === 'page_views' ? views(n) : col === 'poems' ? [poem({ status: 'published' })] : [], error: null }));
    countDocsMock.mockImplementation(async (col) => ({ data: col === 'page_views' ? total : 0, error: null }));
  }

  it('o dashboard lê os 2.500 mais recentes, informa o corte e não lê mais page_views', async () => {
    vi.stubEnv('VITEST', '');
    withViews(2500, 4000);

    await renderDashboard(container);
    await wait();

    const query = listDocsMock.mock.calls.find(c => c[0] === 'page_views')[1];
    expect(query).toMatchObject({ orderBy: ['created_at', 'desc'], limit: 2500 });
    expect(container.querySelector('#dashboard-views-cut').textContent).toContain('2500 acessos mais recentes de 4000');
    expect(container.querySelector('#visits-kpi-card').textContent).toContain('4000');
    expect(syncMostReadMock).toHaveBeenCalledWith(expect.objectContaining({ readBudget: 0 }));
    expect(syncMostReadMock.mock.calls[0][0].recentViews).toHaveLength(2500);
  });

  it('abaixo do teto não há aviso nem contagem extra', async () => {
    withViews(10, 10);
    await renderDashboard(container);

    expect(container.querySelector('#dashboard-views-cut')).toBeNull();
    expect(countDocsMock).not.toHaveBeenCalledWith('page_views', expect.anything());
  });

  it('a lista de obras ordena por data e avisa o corte', async () => {
    withViews(5000, 9000);
    await renderList(container);

    const query = listDocsMock.mock.calls.find(c => c[0] === 'page_views')[1];
    expect(query).toMatchObject({ orderBy: ['created_at', 'desc'], limit: 5000 });
    expect(container.querySelector('#list-views-cut').textContent).toContain('5000 acessos mais recentes de 9000');
  });
});

describe('RF05: listas paginadas no painel', () => {
  const now = new Date().toISOString();

  it('erros: indicadores do servidor, "Carregar mais" e ação em lote sobre todos', async () => {
    const log = (id) => ({ id, message: id, status: 'open', created_at: now });
    listDocsMock.mockImplementation(async (_col, opts) => {
      if (opts.where) return { data: [log('e1'), log('e2'), log('e3')], error: null };
      return opts.after
        ? { data: [log('e2')], error: null, cursor: 'c2', hasMore: false }
        : { data: [log('e1')], error: null, cursor: 'c1', hasMore: true };
    });
    countDocsMock.mockResolvedValue({ data: 3, error: null });

    await renderErrorLogs(container);
    expect(listDocsMock.mock.calls[0][1]).toMatchObject({ limit: 200, paged: true });
    expect(container.querySelector('#kpi-open-errors').textContent).toBe('3');
    expect(container.querySelector('#error-total-count').textContent).toBe('3');
    expect(container.querySelector('#error-cut-notice').style.display).toBe('flex');

    container.querySelector('#quick-resolve-all-open-btn').click();
    await wait();
    expect(updateDocByIdMock.mock.calls.map(c => c[1])).toEqual(['e1', 'e2', 'e3']);

    container.querySelector('#load-more-errors-btn').click();
    await wait();
    expect(listDocsMock).toHaveBeenCalledWith('error_logs', expect.objectContaining({ after: 'c1' }));
    expect(container.querySelector('#error-cut-notice').style.display).toBe('none');
  });

  it('comentários: avisa o corte e os pendentes fora da lista', async () => {
    listDocsMock.mockImplementation(async (col) => (col === 'poem_comments'
      ? { data: [{ id: 'k1', author_name: 'A', content: 'oi', approved: true, created_at: now }], error: null, hasMore: true }
      : { data: [], error: null }));
    countDocsMock.mockResolvedValue({ data: 2, error: null });

    await renderComments(container);
    expect(container.querySelector('#comments-cut-notice').textContent).toContain('2 pendente(s)');

    container.querySelector('#load-more-comments-btn').click();
    await wait();
    expect(listDocsMock).toHaveBeenCalledWith('poem_comments', expect.objectContaining({ limit: 200 }));
  });

  it('assinantes: totais do servidor, CSV completo e cadastro manual sem sobrescrever', async () => {
    const sub = { id: 'a@example.com', email: 'a@example.com', active: true, created_at: now };
    listDocsMock.mockImplementation(async (_col, opts) => (opts.paged
      ? { data: [sub], error: null, hasMore: true }
      : { data: opts.where ? [] : [sub], error: null }));
    countDocsMock.mockResolvedValue({ data: 500, error: null });
    getDocByIdMock.mockResolvedValue({ data: { id: 'b@example.com' }, error: null });
    window.prompt = vi.fn(() => 'b@example.com');
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    HTMLAnchorElement.prototype.click = vi.fn();

    await renderSubscribers(container);
    expect(container.querySelector('#subscribers-cut-notice').textContent).toContain('de 500');

    container.querySelector('#export-csv-btn').click();
    await wait();
    expect(listDocsMock).toHaveBeenLastCalledWith('subscribers', { orderBy: ['created_at', 'desc'] });

    container.querySelector('#add-subscriber-btn').click();
    await wait();
    expect(window.alert).toHaveBeenCalledWith('Este e-mail já está cadastrado.');
    expect(insertDocsMock).not.toHaveBeenCalled();
  });
});
