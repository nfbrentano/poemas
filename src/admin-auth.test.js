import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./pages/admin/data.js', () => ({
  getAdminSession: vi.fn(),
  signOutAdmin: vi.fn(),
  listDocs: vi.fn().mockResolvedValue({ data: [] }),
  countDocs: vi.fn().mockResolvedValue({ data: 0 }),
}));

vi.mock('./router.js', () => ({
  navigateTo: vi.fn(),
}));

import adminPage from './pages/admin.js';
import { getAdminSession } from './pages/admin/data.js';
import { navigateTo } from './router.js';

describe('Admin Auth & Hardening (CA01, CT01, RF01)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redireciona para /login mesmo quando ?bypass_auth=true é passado se não autenticado', async () => {
    delete window.location;
    window.location = new URL('https://poemas.exemplo.com/admin?bypass_auth=true');

    getAdminSession.mockResolvedValueOnce(null);

    const container = document.createElement('div');
    await adminPage.render(container);

    expect(navigateTo).toHaveBeenCalledWith('/login', { replace: true });
    expect(container.innerHTML).toBe('');
  });

  it('permite renderização quando usuário autenticado', async () => {
    delete window.location;
    window.location = new URL('https://poemas.exemplo.com/admin');

    getAdminSession.mockResolvedValueOnce({ uid: 'admin-1', email: 'nfgbrentano@gmail.com' });

    const container = document.createElement('div');
    await adminPage.render(container);

    expect(navigateTo).not.toHaveBeenCalled();
    expect(container.querySelector('.admin-layout')).not.toBeNull();
    expect(container.querySelector('#logout-btn')).not.toBeNull();
  });

  it('permite renderização para a conta natanaelfernando@outlook.com (CA01, CA04)', async () => {
    delete window.location;
    window.location = new URL('https://poemas.exemplo.com/admin?view=list');

    getAdminSession.mockResolvedValueOnce({ uid: 'facb36ce-a587-4277-b56f-884a46216127', email: 'natanaelfernando@outlook.com' });

    const container = document.createElement('div');
    await adminPage.render(container);

    expect(navigateTo).not.toHaveBeenCalled();
    expect(container.querySelector('.admin-layout')).not.toBeNull();
  });

  it('renderDashboard ignora page_views com created_at inválido sem lançar RangeError', async () => {
    const { listDocs } = await import('./pages/admin/data.js');
    const { renderDashboard } = await import('./pages/admin/dashboard.js');

    listDocs.mockImplementation(async (col) => {
      if (col === 'page_views') {
        return {
          data: [
            { created_at: '9999-invalido', page: '/poema/x' },
            { created_at: new Date().toISOString(), page: '/poema/y' },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    const container = document.createElement('div');
    await renderDashboard(container);

    expect(container.querySelector('.error')).toBeNull();
    expect(container.textContent).toContain('Bem-vindo ao Painel Admin');
  });
});
