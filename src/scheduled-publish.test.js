import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createFakeDb } from './test-utils/fake-firestore.js';

const require = createRequire(import.meta.url);
const {
  getDueScheduledPoems,
  preparePromotionPayload,
  isNewsletterDelivered,
  isPushDelivered,
  dispatchDeployWorkflow,
  runScheduledPublish
} = require('../functions/scheduled-publish.js');
const { sendPoemNewsletter } = require('../functions/newsletter-send.js');
const { sendPushForPoem } = require('../functions/push-helpers.js');

const now = new Date('2026-12-24T12:00:00.000Z');
const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn() };
const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3600 * 1000).toISOString();

const duePoem = (extra = {}) => ({
  title: 'Aurora',
  slug: 'aurora',
  content: 'Verso',
  status: 'scheduled',
  scheduled_at: at(0.5),
  notify_newsletter_on_publish: true,
  notify_push_on_publish: true,
  ...extra
});

function deps(db, overrides = {}) {
  return {
    db,
    now,
    logger,
    logErrorFn: vi.fn(async () => {}),
    sendNewsletter: vi.fn(async () => ({ successCount: 2, failCount: 0, abortError: null })),
    sendPush: vi.fn(async () => ({ sent: 1, failed: 0, unexpectedErrors: 0 })),
    dispatchDeploy: vi.fn(async () => {}),
    ...overrides
  };
}

describe('Publicador agendado (SDD 2026-12-23)', () => {
  it('seleciona apenas agendados com data vencida', () => {
    const poems = [
      { id: 'a', status: 'scheduled', scheduled_at: at(1) },
      { id: 'b', status: 'scheduled', scheduled_at: at(0) },
      { id: 'c', status: 'scheduled', scheduled_at: at(-1) },
      { id: 'd', status: 'scheduled', scheduled_at: null },
      { id: 'e', status: 'scheduled', scheduled_at: 'x' },
      { id: 'f', status: 'draft', scheduled_at: at(1) }
    ];
    expect(getDueScheduledPoems(poems, now).map(p => p.id)).toEqual(['a', 'b']);
    expect(getDueScheduledPoems(null, now)).toEqual([]);
  });

  it('a promoção preserva o horário agendado e não marca nada como enviado', () => {
    const payload = preparePromotionPayload(duePoem(), now);
    expect(payload).toMatchObject({ status: 'published', published_at: at(0.5), updated_at: now.toISOString(), deploy_pending: true, notify_retry_since: now.toISOString() });
    expect(payload).not.toHaveProperty('newsletter_sent_at');
    expect(payload).not.toHaveProperty('push_sent_at');
    expect(payload).not.toHaveProperty('notify_newsletter_on_publish');
  });

  it('CA01 & RNF01: duas execuções publicam, disparam o deploy e notificam uma única vez', async () => {
    const db = createFakeDb({ poems: { p1: duePoem(), future: duePoem({ scheduled_at: at(-2) }) } });
    const options = deps(db);

    const first = await runScheduledPublish(options);
    const second = await runScheduledPublish(options);

    expect(first.published).toEqual(['p1']);
    expect(second.published).toEqual([]);
    expect(first.errors).toEqual([]);
    expect(options.dispatchDeploy).toHaveBeenCalledTimes(1);
    expect(options.sendNewsletter).toHaveBeenCalledTimes(1);
    expect(options.sendPush).toHaveBeenCalledTimes(1);
    expect(db.read('poems', 'p1')).toMatchObject({
      status: 'published',
      published_at: at(0.5),
      deploy_pending: false,
      notify_newsletter_on_publish: false,
      notify_push_on_publish: false,
      newsletter_sent_at: now.toISOString(),
      push_sent_at: now.toISOString(),
      notify_retry_since: null
    });
    expect(db.read('poems', 'future').status).toBe('scheduled');
  });

  it('CA01: execuções simultâneas não publicam nem enviam em dobro', async () => {
    const db = createFakeDb({ poems: { p1: duePoem() } });
    const options = deps(db);

    const results = await Promise.all([runScheduledPublish(options), runScheduledPublish(options)]);

    expect(results.flatMap(r => r.published)).toEqual(['p1']);
    expect(options.sendNewsletter).toHaveBeenCalledTimes(1);
    expect(options.sendPush).toHaveBeenCalledTimes(1);
  });

  it('dispara o deploy antes de enviar as notificações', async () => {
    const order = [];
    const db = createFakeDb({ poems: { p1: duePoem() } });
    await runScheduledPublish(deps(db, {
      dispatchDeploy: async () => order.push('deploy'),
      sendNewsletter: async () => { order.push('newsletter'); return { failCount: 0 }; },
      sendPush: async () => { order.push('push'); return { sent: 1, unexpectedErrors: 0 }; }
    }));
    expect(order).toEqual(['deploy', 'newsletter', 'push']);
  });

  it('CA04: falha da newsletter não grava newsletter_sent_at, reporta a falha e repete depois', async () => {
    const db = createFakeDb({ poems: { p1: duePoem() } });
    const logErrorFn = vi.fn(async () => {});
    const sendNewsletter = vi.fn()
      .mockRejectedValueOnce(new Error('SMTP fora do ar'))
      .mockResolvedValue({ successCount: 1, failCount: 0, abortError: null });
    const options = deps(db, { sendNewsletter, logErrorFn });

    const first = await runScheduledPublish(options);

    expect(first.errors).toEqual([{ phase: 'newsletter', poemId: 'p1', error: 'SMTP fora do ar' }]);
    expect(db.read('poems', 'p1').newsletter_sent_at).toBeUndefined();
    expect(db.read('poems', 'p1').notify_newsletter_on_publish).toBe(true);
    expect(db.read('poems', 'p1').push_sent_at).toBe(now.toISOString());
    expect(logErrorFn).toHaveBeenCalledWith(db, expect.any(Error), expect.objectContaining({ category: 'smtp', route_or_task: 'publishScheduledPoems' }));

    const second = await runScheduledPublish({ ...options, now: new Date(now.getTime() + 3600 * 1000) });

    expect(second.errors).toEqual([]);
    expect(sendNewsletter).toHaveBeenCalledTimes(2);
    expect(options.sendPush).toHaveBeenCalledTimes(1);
    expect(db.read('poems', 'p1')).toMatchObject({ notify_newsletter_on_publish: false, notify_retry_since: null });
    expect(db.read('poems', 'p1').newsletter_sent_at).toBeTruthy();
  });

  it('envio parcial, abortado ou push sem entregas não contam como enviados', () => {
    expect(isNewsletterDelivered({ successCount: 3, failCount: 1 })).toBe(false);
    expect(isNewsletterDelivered({ failCount: 0, abortError: new Error('quota') })).toBe(false);
    expect(isNewsletterDelivered({ failCount: 0, abortError: null })).toBe(true);
    expect(isPushDelivered({ sent: 0, unexpectedErrors: 2 })).toBe(false);
    expect(isPushDelivered({ sent: 1, unexpectedErrors: 2 })).toBe(true);
    expect(isPushDelivered({ sent: 0, unexpectedErrors: 0 })).toBe(true);
  });

  it('D02: vencido há mais de 24h sai sem newsletter nem push, com o motivo registrado', async () => {
    const db = createFakeDb({ poems: { old: duePoem({ scheduled_at: at(25) }), recent: duePoem({ slug: 'b', scheduled_at: at(23) }) } });
    const options = deps(db);

    const result = await runScheduledPublish(options);

    expect(result.published.sort()).toEqual(['old', 'recent']);
    expect(result.skippedNotifications).toEqual(['old']);
    expect(options.sendNewsletter.mock.calls).toEqual([['recent']]);
    expect(options.sendPush.mock.calls).toEqual([['recent']]);
    expect(db.read('poems', 'old')).toMatchObject({
      status: 'published',
      notify_newsletter_on_publish: false,
      notify_push_on_publish: false,
      notify_skipped_reason: 'overdue_more_than_24h'
    });
    expect(db.read('poems', 'old').newsletter_sent_at).toBeUndefined();
  });

  it('para de repetir depois de 24h e mantém as flags', async () => {
    const db = createFakeDb({ poems: { p1: duePoem({ status: 'published', notify_retry_since: at(25) }) } });
    const options = deps(db);

    const result = await runScheduledPublish(options);

    expect(options.sendNewsletter).not.toHaveBeenCalled();
    expect(result.errors.map(e => e.phase)).toEqual(['notify_expired']);
    expect(db.read('poems', 'p1')).toMatchObject({
      notify_newsletter_on_publish: true,
      notify_retry_since: null,
      notify_skipped_reason: 'retry_window_expired'
    });
  });

  it('não envia por poema que voltou a rascunho nem por flags antigas de publicados pelo painel', async () => {
    const db = createFakeDb({
      poems: {
        reverted: duePoem({ status: 'draft', notify_retry_since: at(1) }),
        panel: duePoem({ status: 'published' })
      }
    });
    const options = deps(db);

    await runScheduledPublish(options);

    expect(options.sendNewsletter).not.toHaveBeenCalled();
    expect(options.sendPush).not.toHaveBeenCalled();
    expect(db.read('poems', 'reverted').notify_retry_since).toBeNull();
  });

  it('deploy recusado é reportado e tentado de novo na execução seguinte', async () => {
    const db = createFakeDb({ poems: { p1: duePoem({ notify_newsletter_on_publish: false, notify_push_on_publish: false }) } });
    const dispatchDeploy = vi.fn().mockRejectedValueOnce(new Error('HTTP 401')).mockResolvedValue();
    const options = deps(db, { dispatchDeploy });

    const first = await runScheduledPublish(options);
    expect(first.errors.map(e => e.phase)).toEqual(['deploy']);
    expect(db.read('poems', 'p1').deploy_pending).toBe(true);

    const second = await runScheduledPublish(options);
    expect(second.deployDispatched).toBe(true);
    expect(db.read('poems', 'p1').deploy_pending).toBe(false);
  });

  it('dispatchDeployWorkflow chama a API do GitHub com o token e a branch main', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));
    await dispatchDeployWorkflow({ token: 'token-de-teste\n', fetchImpl });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.github.com/repos/nfbrentano/poemas/actions/workflows/deploy.yml/dispatches');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer token-de-teste');
    expect(JSON.parse(init.body)).toEqual({ ref: 'main' });

    await expect(dispatchDeployWorkflow({ token: '', fetchImpl })).rejects.toThrow('GH_DISPATCH_TOKEN');
    await expect(dispatchDeployWorkflow({ token: 't', fetchImpl: async () => ({ ok: false, status: 403 }) })).rejects.toThrow('HTTP 403');
  });

  it('com os envios reais (SMTP e Web Push simulados) usa a campanha e o histórico, sem login de admin', async () => {
    const db = createFakeDb({
      poems: { p1: duePoem() },
      subscribers: { 'a@example.com': { email: 'a@example.com', active: true, unsubscribe_token: 't1' } },
      push_subscriptions: { s1: { subscription: { endpoint: 'https://fcm.googleapis.com/x', keys: {} } } }
    });
    const sendMail = vi.fn(async () => ({}));
    const webPush = { setVapidDetails: vi.fn(), sendNotification: vi.fn(async () => {}) };

    const result = await runScheduledPublish(deps(db, {
      sendNewsletter: (poemId) => sendPoemNewsletter({
        dbInstance: db,
        poemId,
        sender: { name: 'Autor', address: 'autor@example.com' },
        siteUrl: 'https://example.com',
        unsubscribeApiUrl: 'https://example.com/u',
        createTransporter: () => ({ sendMail, close: vi.fn() }),
        logger
      }),
      sendPush: (poemId) => sendPushForPoem({
        data: { poemId }, dbInstance: db, webPush, vapidPublicKey: 'pub', vapidPrivateKey: 'priv', logger
      })
    }));

    expect(result.errors).toEqual([]);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(webPush.sendNotification).toHaveBeenCalledTimes(1);
    expect(db.list('newsletter_campaigns/p1/recipients')).toEqual([expect.objectContaining({ status: 'sent' })]);
    expect(db.list('email_campaign_logs').map(l => l.channel).sort()).toEqual(['newsletter', 'push']);
  });
});
