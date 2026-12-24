import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { isoToLocalInput, localInputToIso, formatSiteDateTime } from './utils/datetime.js';

const listDocsMock = vi.fn();
const getDocByIdMock = vi.fn();
const insertDocsMock = vi.fn();
const updateDocByIdMock = vi.fn();
const callFunctionMock = vi.fn();
const deletePoemMock = vi.fn();
const deleteCollectionMock = vi.fn();
const navigateToMock = vi.fn();

vi.mock('./pages/admin/data.js', () => ({
  listDocs: (...args) => listDocsMock(...args),
  countDocs: async () => ({ data: 0, error: null }),
  getDocById: (...args) => getDocByIdMock(...args),
  insertDocs: (...args) => insertDocsMock(...args),
  updateDocById: (...args) => updateDocByIdMock(...args),
  deleteDocById: vi.fn(),
  deletePoemWithRelations: (...args) => deletePoemMock(...args),
  deleteCollectionWithRelations: (...args) => deleteCollectionMock(...args),
  replaceCollectionPoems: vi.fn(),
  callFunction: (...args) => callFunctionMock(...args),
  uploadFile: vi.fn(),
  getPublicFileUrl: vi.fn()
}));
vi.mock('./router.js', () => ({ navigateTo: (...args) => navigateToMock(...args) }));

const { renderEditor } = await import('./pages/admin/editor.js');
const { renderList } = await import('./pages/admin/list.js');
const { renderCollections } = await import('./pages/admin/collections.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const click = (el, detail = 1) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));

const draft = (extra = {}) => ({
  id: 'p1', title: 'Aurora', slug: 'aurora', content: 'Verso', status: 'draft', tags: [], collection_slugs: [], ...extra
});

let container;
let stored;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.alert = vi.fn();
  window.confirm = vi.fn(() => true);
  document.body.innerHTML = '<div id="app"></div>';
  container = document.getElementById('app');
  stored = draft();
  listDocsMock.mockResolvedValue({ data: [], error: null });
  getDocByIdMock.mockImplementation(async () => ({ data: { ...stored }, error: null }));
  updateDocByIdMock.mockImplementation(async (_col, _id, payload) => { Object.assign(stored, payload); return { error: null }; });
  callFunctionMock.mockResolvedValue({ data: { successCount: 1, failCount: 0, sent: 1, failed: 0 }, error: null });
});

afterEach(() => vi.useRealTimers());

async function openEditor() {
  await renderEditor(container, 'p1');
  await tick();
}

const submit = async () => {
  container.querySelector('#editor-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  await tick();
};

describe('CA02 & RNF02: o horário agendado não se desloca', () => {
  it('ISO -> campo -> ISO é estável em horário de Brasília', () => {
    let iso = '2026-12-25T12:00:00.000Z';
    for (let i = 0; i < 3; i++) {
      expect(isoToLocalInput(iso)).toBe('2026-12-25T09:00');
      iso = localInputToIso(isoToLocalInput(iso));
    }
    expect(iso).toBe('2026-12-25T12:00:00.000Z');
    expect(localInputToIso('')).toBeNull();
    expect(isoToLocalInput('lixo')).toBe('');
    expect(formatSiteDateTime('2026-12-25T02:30:00.000Z')).toContain('24/12/2026');
  });

  it('agendamento às 09:00 continua 09:00 depois de reabrir e gravar 3 vezes', async () => {
    stored = draft({ status: 'scheduled', scheduled_at: localInputToIso('2026-12-25T09:00') });

    for (let i = 0; i < 3; i++) {
      await openEditor();
      expect(container.querySelector('#scheduled-at').value).toBe('2026-12-25T09:00');
      await submit();
    }

    expect(updateDocByIdMock).toHaveBeenCalledTimes(3);
    expect(stored.scheduled_at).toBe('2026-12-25T12:00:00.000Z');
  });

  it('a restauração do rascunho local converte o horário da mesma forma', async () => {
    stored = draft({ status: 'scheduled', scheduled_at: '2026-12-25T12:00:00.000Z' });
    localStorage.setItem('admin_draft_p1', JSON.stringify({ ...stored, title: 'Aurora (rascunho)', scheduled_at: '2026-12-26T12:00:00.000Z', savedAt: new Date().toISOString() }));
    await openEditor();

    click(container.querySelector('#restore-draft-btn'));

    expect(container.querySelector('#scheduled-at').value).toBe('2026-12-26T09:00');
  });
});

describe('CA03: cliques repetidos', () => {
  it('triplo clique em "Publicar Agora" só pede confirmação', async () => {
    await openEditor();
    const btn = container.querySelector('#publish-btn');

    click(btn, 1);
    click(btn, 2);
    click(btn, 3);
    await tick();
    click(btn, 2); // 2º clique de um clique duplo que chega depois da validação
    await tick();

    expect(btn.innerText).toContain('Confirmar');
    expect(updateDocByIdMock).not.toHaveBeenCalled();
    expect(callFunctionMock).not.toHaveBeenCalled();
  });

  it('três click() seguidos não publicam (CT03)', async () => {
    await openEditor();
    const btn = container.querySelector('#publish-btn');

    btn.click();
    btn.click();
    btn.click();
    await tick();

    expect(updateDocByIdMock).not.toHaveBeenCalled();
  });

  it('confirmação deliberada publica uma única vez, mesmo com mais cliques durante o envio', async () => {
    await openEditor();
    container.querySelector('#notify-newsletter-on-publish').checked = true;
    const btn = container.querySelector('#publish-btn');

    click(btn);
    await tick();
    click(btn);
    click(btn);
    await tick();

    expect(updateDocByIdMock.mock.calls.filter(c => c[2].status === 'published')).toHaveLength(1);
    expect(callFunctionMock).toHaveBeenCalledTimes(1);
  });

  it('clique duplo não confirma exclusão na lista de obras', async () => {
    listDocsMock.mockImplementation(async (col) => ({ data: col === 'poems' ? [draft()] : [], error: null }));
    deletePoemMock.mockResolvedValue({ error: null });
    await renderList(container);
    const btn = container.querySelector('.delete-btn');

    click(btn, 1);
    click(btn, 2);
    click(btn, 3);
    await tick();
    expect(btn.innerText).toBe('Tem certeza?');
    expect(deletePoemMock).not.toHaveBeenCalled();

    click(btn, 1);
    await tick();
    expect(deletePoemMock).toHaveBeenCalledTimes(1);
  });

  it('clique duplo não confirma exclusão de coleção', async () => {
    listDocsMock.mockImplementation(async (col) => ({ data: col === 'collections' ? [{ id: 'c1', name: 'Mar', slug: 'mar' }] : [], error: null }));
    await renderCollections(container);
    const btn = container.querySelector('.delete-col-btn');

    click(btn, 1);
    click(btn, 2);
    await tick();

    expect(deleteCollectionMock).not.toHaveBeenCalled();
  });
});

describe('RF04: o painel só marca como enviado o que foi enviado', () => {
  async function publishWithNewsletter() {
    await openEditor();
    container.querySelector('#notify-newsletter-on-publish').checked = true;
    const btn = container.querySelector('#publish-btn');
    click(btn);
    await tick();
    click(btn);
    await tick();
  }

  it('falha no envio mantém a flag, não grava newsletter_sent_at e avisa', async () => {
    callFunctionMock.mockResolvedValue({ error: new Error('SMTP fora do ar') });
    await publishWithNewsletter();

    expect(stored.status).toBe('published');
    expect(stored.notify_newsletter_on_publish).toBe(true);
    expect(stored.newsletter_sent_at).toBeUndefined();
    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('SMTP fora do ar'));
    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('pendente'));
  });

  it('envio parcial também continua pendente', async () => {
    callFunctionMock.mockResolvedValue({ data: { successCount: 1, failCount: 1 }, error: null });
    await publishWithNewsletter();

    expect(stored.notify_newsletter_on_publish).toBe(true);
    expect(stored.newsletter_sent_at).toBeUndefined();
  });
});

describe('CA05: "Gravar" na passagem para "Publicado"', () => {
  async function changeToPublished() {
    stored = draft({ status: 'scheduled', scheduled_at: '2026-12-30T12:00:00.000Z', notify_newsletter_on_publish: true, notify_push_on_publish: true });
    await openEditor();
    const select = container.querySelector('#poem-status');
    select.value = 'published';
    select.dispatchEvent(new Event('change'));
  }

  it('mantém as caixas visíveis e, aceito o envio, envia e desliga as flags', async () => {
    await changeToPublished();
    expect(container.querySelector('#publish-notifications-fields').style.display).toBe('flex');

    await submit();

    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('a newsletter e o Web Push'));
    expect(callFunctionMock.mock.calls.map(c => c[0])).toEqual(['sendNewsletter', 'sendPushNotification']);
    expect(stored).toMatchObject({ status: 'published', notify_newsletter_on_publish: false, notify_push_on_publish: false });
    expect(stored.newsletter_sent_at).toBeTruthy();
  });

  it('recusado o envio, limpa as flags sem enviar', async () => {
    window.confirm = vi.fn(() => false);
    await changeToPublished();
    await submit();

    expect(callFunctionMock).not.toHaveBeenCalled();
    expect(stored).toMatchObject({ status: 'published', notify_newsletter_on_publish: false, notify_push_on_publish: false, notify_retry_since: null });
  });

  it('editar um já publicado não sobrescreve flags pendentes', async () => {
    stored = draft({ status: 'published', notify_newsletter_on_publish: true });
    await openEditor();
    await submit();

    const payload = updateDocByIdMock.mock.calls[0][2];
    expect(payload).not.toHaveProperty('notify_newsletter_on_publish');
    expect(payload).not.toHaveProperty('notify_push_on_publish');
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('não desfaz uma publicação feita pelo agendador com o editor aberto', async () => {
    stored = draft({ status: 'scheduled', scheduled_at: '2026-12-25T12:00:00.000Z' });
    await openEditor();
    stored.status = 'published';

    await submit();

    expect(updateDocByIdMock).not.toHaveBeenCalled();
    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('já foi publicado'));
  });
});

describe('CA06: 404.html entrega conteúdo novo à SPA', () => {
  const script = readFileSync('public/404.html', 'utf-8').match(/<script type="text\/javascript">([\s\S]*?)<\/script>/)[1];

  function run(pathname, knownRoutes = ['/', '/sobre']) {
    const session = new Map();
    const replace = vi.fn();
    const fakeWindow = { location: { pathname, search: '', hash: '', replace }, __KNOWN_ROUTES__: knownRoutes };
    new Function('window', 'sessionStorage', script)(fakeWindow, { setItem: (k, v) => session.set(k, v) });
    return { replaced: replace.mock.calls[0]?.[0] ?? null, redirect: session.get('redirect') ?? null };
  }

  it.each(['/poema/novo-poema/', '/poema/novo-poema', '/colecao/nova/', '/sentimento/saudade/'])('%s vai para a SPA', (path) => {
    expect(run(path)).toEqual({ replaced: '/', redirect: path });
  });

  it.each(['/xyz', '/poema/', '/poema/a/b', '/outra/coisa'])('%s continua no 404', (path) => {
    expect(run(path)).toEqual({ replaced: null, redirect: null });
  });
});

describe('CA07: textos descrevem o mecanismo real', () => {
  it('editor cita a rotina de hora em hora e o README cita a Cloud Function, sem o workflow antigo', async () => {
    stored = draft({ status: 'scheduled', scheduled_at: '2026-12-25T12:00:00.000Z' });
    await openEditor();
    expect(container.querySelector('#scheduling-fields').textContent).toContain('a cada hora cheia');
    expect(container.querySelector('#scheduling-fields').textContent).toContain('25/12/2026');

    const readme = readFileSync('README.md', 'utf-8');
    expect(readme).toContain('publishScheduledPoems');
    expect(readme).not.toContain('publish-scheduled.yml');
  });
});

describe('CA06: slug inexistente entregue à SPA continua mostrando 404', () => {
  it('a página do poema mostra "Página não encontrada"', async () => {
    vi.doMock('./utils/firebase.js', () => ({ db: {} }));
    vi.doMock('firebase/firestore', () => ({
      collection: vi.fn(), query: vi.fn(), where: vi.fn(), limit: vi.fn(), orderBy: vi.fn(),
      getDocs: vi.fn(async () => ({ empty: true, docs: [], forEach: () => {} }))
    }));
    vi.doMock('./utils/poems-store.js', () => ({ getPublishedPoems: vi.fn(async () => []) }));
    const { default: poemPage } = await import('./pages/poem.js');

    await poemPage.render(container, { slug: 'nao-existe' });
    await tick();

    expect(container.querySelector('.not-found-page')).not.toBeNull();
    poemPage.cleanup();
  });
});
