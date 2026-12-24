import { describe, it, expect, vi, afterEach } from 'vitest';
import { passesTurnstile } from '../functions/turnstile.js';
import { createTurnstile } from './components/turnstile.js';

const reply = (success) => vi.fn().mockResolvedValue({ json: async () => ({ success }) });

describe('[FIX] Segurança: captcha Turnstile na newsletter', () => {
  afterEach(() => { delete window.turnstile; });

  it('sem chave secreta, não verifica nada', async () => {
    const fetchImpl = vi.fn();
    expect(await passesTurnstile(undefined, { secret: '', fetchImpl })).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('recusa sem token, com token inválido ou se a Cloudflare não responder', async () => {
    expect(await passesTurnstile('', { secret: 's', fetchImpl: reply(true) })).toBe(false);
    expect(await passesTurnstile('x', { secret: 's', fetchImpl: reply(false) })).toBe(false);
    const offline = vi.fn().mockRejectedValue(new Error('rede'));
    expect(await passesTurnstile('x', { secret: 's', fetchImpl: offline })).toBe(false);
  });

  it('aceita token válido e envia segredo, token e IP', async () => {
    const fetchImpl = reply(true);
    expect(await passesTurnstile('tok', { secret: 's', ip: '1.2.3.4', fetchImpl })).toBe(true);
    const body = fetchImpl.mock.calls[0][1].body;
    expect(Object.fromEntries(body)).toEqual({ secret: 's', response: 'tok', remoteip: '1.2.3.4' });
  });

  it('entrega o token do widget e pede outro depois do reset', async () => {
    let options;
    window.turnstile = { render: vi.fn((_el, o) => { options = o; return 'w1'; }), reset: vi.fn() };
    const captcha = createTurnstile(document.createElement('div'), 'chave');

    const first = captcha.getToken();
    await vi.waitFor(() => expect(options).toBeTruthy());
    options.callback('token-1');
    expect(await first).toBe('token-1');

    await captcha.reset();
    expect(window.turnstile.reset).toHaveBeenCalledWith('w1');
    const second = captcha.getToken();
    await Promise.resolve();
    await Promise.resolve();
    options.callback('token-2');
    expect(await second).toBe('token-2');
    expect(window.turnstile.render).toHaveBeenCalledTimes(1);
  });
});
