import { describe, it, expect, vi } from 'vitest';
import nodemailer from 'nodemailer';
import {
  classifySmtpError,
  buildMailOptions,
  buildUnsubscribeApiUrl,
  sendCampaign
} from '../functions/newsletter-send.js';
import { handleUnsubscribeLogic } from '../functions/newsletter-helpers.js';
import { planSubscriberDedupe } from '../scripts/dedupe-subscribers.js';
import { describeNewsletterResult } from './pages/admin/newsletter-result.js';
import { renderEmailHistory } from './pages/admin/emails.js';
import { renderSubscribers } from './pages/admin/subscribers.js';
import * as data from './pages/admin/data.js';

vi.mock('./pages/admin/data.js', () => ({
  listDocs: vi.fn(),
  insertDocs: vi.fn(),
  updateDocById: vi.fn(),
  callFunction: vi.fn()
}));

const silentLogger = { error: vi.fn() };
const smtpError = (props) => Object.assign(new Error(props.response || 'falha'), props);

function fakeCampaign() {
  const store = new Map();
  const ref = (id) => ({
    create: async (data) => {
      if (store.has(id)) throw Object.assign(new Error('exists'), { code: 6 });
      store.set(id, data);
    },
    get: async () => ({ data: () => store.get(id) }),
    update: async (data) => store.set(id, { ...store.get(id), ...data }),
    delete: async () => store.delete(id)
  });
  return { store, campaignRef: { collection: () => ({ doc: ref }) } };
}

const makeRecipients = (n) =>
  Array.from({ length: n }, (_, i) => ({
    email: `leitor${i}@exemplo.com`,
    unsubscribe_token: `tok-${i}`,
    ref: { update: vi.fn().mockResolvedValue() }
  }));

/** Transporte falso: `failures` mapeia e-mail -> erro lançado. */
function fakeTransporter(failures = {}) {
  const sent = [];
  return {
    sent,
    sendMail: vi.fn(async ({ to }) => {
      if (failures[to]) throw failures[to];
      sent.push(to);
      return { rejected: [] };
    })
  };
}

const run = (recipients, transporter, campaignRef = null) =>
  sendCampaign({
    recipients,
    transporter,
    campaignRef,
    logger: silentLogger,
    buildMail: (r) => ({ to: r.email })
  });

describe('[FIX] Newsletter: envio e descadastro (SDD 2026-12-23)', () => {
  it('classifica erros de SMTP', () => {
    expect(classifySmtpError({ code: 'EAUTH' })).toBe('fatal');
    expect(classifySmtpError({ responseCode: 550, response: '550-5.4.5 Daily user sending limit exceeded' })).toBe('fatal');
    expect(classifySmtpError({ responseCode: 421, response: '421-4.7.0 Try again later' })).toBe('fatal');
    expect(classifySmtpError({ responseCode: 550, response: '550-5.1.1 No such user' })).toBe('permanent');
    expect(classifySmtpError({ responseCode: 550, command: 'RCPT TO', response: '550 unknown' })).toBe('permanent');
    expect(classifySmtpError({ responseCode: 550, response: '550-5.7.1 Message blocked' })).toBe('transient');
    expect(classifySmtpError({ responseCode: 553, response: '553-5.1.8 Bad sender domain' })).toBe('transient');
    expect(classifySmtpError({ code: 'ETIMEDOUT' })).toBe('transient');
  });

  it('CT01 & CA01: desativa só o endereço recusado em definitivo, com o motivo', async () => {
    const recipients = makeRecipients(3);
    const transporter = fakeTransporter({
      'leitor1@exemplo.com': smtpError({ responseCode: 550, response: '550-5.1.1 No such user' }),
      'leitor2@exemplo.com': smtpError({ code: 'ETIMEDOUT' })
    });

    const result = await run(recipients, transporter);

    expect(recipients[0].ref.update).not.toHaveBeenCalled();
    expect(recipients[2].ref.update).not.toHaveBeenCalled();
    expect(recipients[1].ref.update).toHaveBeenCalledWith(
      expect.objectContaining({ active: false, deactivated_reason: expect.stringContaining('5.1.1') })
    );
    expect(result).toMatchObject({ successCount: 1, failCount: 2, deactivatedCount: 1 });
  });

  it('CA03 (dependências): endereço recusado pelo Nodemailer 11 falha sem desativar o assinante', async () => {
    const recipients = makeRecipients(2);
    recipients[1].email = 'leitor1@exemplo.com Jane';
    const transporter = nodemailer.createTransport({ streamTransport: true, buffer: true });

    const result = await sendCampaign({
      recipients,
      transporter,
      logger: silentLogger,
      buildMail: (r) => ({ from: 'autor@exemplo.com', to: r.email, subject: 't', text: 't' })
    });

    expect(result).toMatchObject({ successCount: 1, failCount: 1, deactivatedCount: 0, abortError: null });
    expect(result.firstError.code).toBe('EENVELOPE');
    recipients.forEach((r) => expect(r.ref.update).not.toHaveBeenCalled());
  });

  it('CT02 & CA02: senha inválida aborta antes de enviar e não altera ninguém', async () => {
    const recipients = makeRecipients(12);
    const transporter = { ...fakeTransporter(), verify: vi.fn().mockRejectedValue(smtpError({ code: 'EAUTH' })) };

    const result = await run(recipients, transporter);

    expect(result.abortError).toBeTruthy();
    expect(transporter.sendMail).not.toHaveBeenCalled();
    recipients.forEach((r) => expect(r.ref.update).not.toHaveBeenCalled());
  });

  it('CA02: cota estourada no meio interrompe os lotes seguintes', async () => {
    const recipients = makeRecipients(12);
    const transporter = fakeTransporter({
      'leitor6@exemplo.com': smtpError({ responseCode: 550, response: '550-5.4.5 Daily user sending limit exceeded' })
    });

    const result = await run(recipients, transporter);

    expect(result.abortError).toBeTruthy();
    expect(transporter.sendMail).toHaveBeenCalledTimes(10);
    recipients.forEach((r) => expect(r.ref.update).not.toHaveBeenCalled());
  });

  it('CT05 & CA05 & CA06: reenvio pula quem já recebeu e conta certo', async () => {
    const recipients = makeRecipients(10);
    const { campaignRef } = fakeCampaign();
    const failing = fakeTransporter({
      'leitor8@exemplo.com': smtpError({ code: 'ETIMEDOUT' }),
      'leitor9@exemplo.com': smtpError({ code: 'ETIMEDOUT' })
    });

    const first = await run(recipients, failing, campaignRef);
    expect(first).toMatchObject({ successCount: 8, failCount: 2, skippedCount: 0 });

    const retry = fakeTransporter();
    const second = await run(recipients, retry, campaignRef);
    expect(retry.sent.sort()).toEqual(['leitor8@exemplo.com', 'leitor9@exemplo.com']);
    expect(second).toMatchObject({ successCount: 2, failCount: 0, skippedCount: 8 });
  });

  it('CA05: execuções simultâneas e cadastros duplicados não enviam em dobro', async () => {
    const recipients = [...makeRecipients(4), { email: 'LEITOR0@exemplo.com' }];
    const { campaignRef } = fakeCampaign();
    const transporter = fakeTransporter();

    await Promise.all([
      run(recipients, transporter, campaignRef),
      run(recipients, transporter, campaignRef)
    ]);

    expect(transporter.sendMail).toHaveBeenCalledTimes(4);
  });

  it('CT03 & CA03: cabeçalho One-Click aponta para a função e o link visível para o site', () => {
    const base = {
      poem: { title: 'Mar', slug: 'mar', content: 'Verso' },
      sender: { name: 'Autor', address: 'autor@exemplo.com' },
      siteUrl: 'https://site.exemplo',
      unsubscribeApiUrl: buildUnsubscribeApiUrl('projeto')
    };

    const mail = buildMailOptions({ ...base, recipient: { email: 'a@b.com', unsubscribe_token: 'abc' } });
    expect(mail.headers['List-Unsubscribe']).toContain(
      '<https://southamerica-east1-projeto.cloudfunctions.net/unsubscribeNewsletter?token=abc>'
    );
    expect(mail.html).toContain('https://site.exemplo/unsubscribe?token=abc');

    // CT04 & CA04: sem token (não é assinante) não há link nem cabeçalho
    const stranger = buildMailOptions({ ...base, recipient: { email: 'x@y.com' } });
    expect(stranger.headers).toEqual({});
    expect(stranger.html).not.toContain('unsubscribe');
    expect(stranger.text).not.toContain('Cancelar inscrição');
  });

  it('RNF01: token de cadastro unificado continua cancelando', async () => {
    const update = vi.fn().mockResolvedValue();
    const dbInstance = {
      collection: () => ({
        where: (field, op, value) => ({
          limit: () => ({
            get: async () =>
              field === 'previous_tokens' && op === 'array-contains' && value === 'antigo'
                ? { empty: false, docs: [{ data: () => ({ active: true }), ref: { update } }] }
                : { empty: true, docs: [] }
          })
        })
      })
    };

    const res = await handleUnsubscribeLogic({ dbInstance, token: 'antigo' });

    expect(res.statusCode).toBe(200);
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ active: false }));
  });

  it('CT06 & CA07: unifica duplicados; cancelamento prevalece e tokens são preservados', () => {
    const { changes, inactiveWithoutUnsubscribe } = planSubscriberDedupe([
      { id: 'ana@x.com', data: { email: 'ana@x.com', active: true, unsubscribe_token: 't1', created_at: '2026-05-01' } },
      { id: 'rnd1', data: { email: 'Ana@X.com', active: false, unsubscribed_at: '2026-06-01', unsubscribe_token: 't2', created_at: '2026-01-01' } },
      { id: 'ok@x.com', data: { email: 'ok@x.com', active: true, unsubscribe_token: 't3' } },
      { id: 'falha@x.com', data: { email: 'falha@x.com', active: false, unsubscribe_token: 't4' } }
    ]);

    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      email: 'ana@x.com',
      deleteIds: ['rnd1'],
      data: {
        active: false,
        unsubscribed_at: '2026-06-01',
        created_at: '2026-01-01',
        unsubscribe_token: 't1',
        previous_tokens: ['t2']
      }
    });
    expect(inactiveWithoutUnsubscribe).toEqual(['falha@x.com']);
  });

  it('resume o resultado do envio para o painel', () => {
    expect(describeNewsletterResult({ successCount: 8, failCount: 2 })).toBe('8 enviado(s), 2 falha(s)');
    expect(describeNewsletterResult({ count: 4 })).toBe('4 enviado(s)');
  });

  it('CT07 & CA08: "Reenviar" num log individual envia só para aquele endereço', async () => {
    data.listDocs.mockImplementation(async (col) => {
      if (col === 'email_campaign_logs') {
        return {
          data: [{ id: 'log-1', poem_id: 'p1', type: 'individual', target_email: 'um@x.com', status: 'success', created_at: '2026-12-01T00:00:00Z' }],
          error: null
        };
      }
      if (col === 'poems') return { data: [{ id: 'p1', title: 'Mar' }], error: null };
      return { data: [], error: null };
    });
    data.callFunction.mockResolvedValue({ data: { successCount: 1 }, error: null });
    vi.stubGlobal('confirm', vi.fn(() => true));
    vi.stubGlobal('alert', vi.fn());
    const container = document.createElement('div');

    await renderEmailHistory(container);
    container.querySelector('.resend-log-btn').click();

    await vi.waitFor(() =>
      expect(data.callFunction).toHaveBeenCalledWith('sendNewsletter', { poemId: 'p1', targetEmail: 'um@x.com' })
    );
    vi.unstubAllGlobals();
  });

  it('CA07: cadastro manual usa o e-mail normalizado como ID', async () => {
    data.listDocs.mockResolvedValue({
      data: [{ id: 'bia@x.com', email: 'bia@x.com', active: true, created_at: '2026-01-01' }],
      error: null
    });
    data.insertDocs.mockResolvedValue({ error: null });
    vi.stubGlobal('alert', vi.fn());
    const container = document.createElement('div');
    await renderSubscribers(container);

    vi.stubGlobal('prompt', vi.fn(() => ' Ana@X.com '));
    container.querySelector('#add-subscriber-btn').click();
    await vi.waitFor(() =>
      expect(data.insertDocs).toHaveBeenCalledWith(
        'subscribers',
        expect.objectContaining({ id: 'ana@x.com', email: 'ana@x.com', active: true })
      )
    );

    data.insertDocs.mockClear();
    await renderSubscribers(container);
    vi.stubGlobal('prompt', vi.fn(() => 'BIA@x.com'));
    container.querySelector('#add-subscriber-btn').click();
    expect(data.insertDocs).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
