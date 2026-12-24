import { describe, it, expect, vi } from 'vitest';
import { passesAppCheck } from '../functions/app-check.js';

const request = (token) => ({ headers: token ? { 'x-firebase-appcheck': token } : {} });

describe('[FIX] Segurança: App Check (RF05)', () => {
  it('sem imposição, aceita chamadas sem token', async () => {
    const verify = vi.fn();
    expect(await passesAppCheck(request(), { enforce: false, verify })).toBe(true);
    expect(verify).not.toHaveBeenCalled();
  });

  it('CA05: com imposição, recusa sem token ou com token inválido', async () => {
    const verify = vi.fn().mockRejectedValue(new Error('invalid'));
    expect(await passesAppCheck(request(), { enforce: true, verify })).toBe(false);
    expect(await passesAppCheck(request('forjado'), { enforce: true, verify })).toBe(false);
  });

  it('com imposição, aceita token válido', async () => {
    const verify = vi.fn().mockResolvedValue({});
    expect(await passesAppCheck(request('ok'), { enforce: true, verify })).toBe(true);
    expect(verify).toHaveBeenCalledWith('ok');
  });
});
