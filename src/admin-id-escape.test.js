import { describe, it, expect, vi, beforeEach } from 'vitest';

const { listDocsMock, updateDocByIdMock, deleteDocByIdMock, insertDocsMock } = vi.hoisted(() => ({
  listDocsMock: vi.fn(),
  updateDocByIdMock: vi.fn(),
  deleteDocByIdMock: vi.fn(),
  insertDocsMock: vi.fn(),
}));

vi.mock('./pages/admin/data.js', () => ({
  listDocs: listDocsMock,
  updateDocById: updateDocByIdMock,
  deleteDocById: deleteDocByIdMock,
  insertDocs: insertDocsMock,
}));

import { renderComments } from './pages/admin/comments.js';
import { renderSubscribers } from './pages/admin/subscribers.js';

describe('RF01 / CA01: Escape de IDs de documentos no painel admin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('comments.js escapa ID contendo "> sem criar elementos HTML injetados', async () => {
    const maliciousId = '"><img src="x" id="injected-comment-el" onerror="alert(1)"><span data-x="';
    listDocsMock.mockImplementation(async (col) => {
      if (col === 'poem_comments') {
        return {
          data: [{
            id: maliciousId,
            poem_id: 'p1',
            author_name: 'Leitor',
            content: 'Belo poema',
            approved: false,
            created_at: '2026-12-23T12:00:00.000Z',
          }],
          error: null,
        };
      }
      return { data: [{ id: 'p1', title: 'Poema', slug: 'poema' }], error: null };
    });

    const container = document.createElement('div');
    await renderComments(container);

    expect(container.querySelector('#injected-comment-el')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    const approveBtn = container.querySelector('.approve-btn');
    const deleteBtn = container.querySelector('.delete-comment-btn');
    expect(approveBtn.dataset.id).toBe(maliciousId);
    expect(deleteBtn.dataset.id).toBe(maliciousId);
  });

  it('subscribers.js escapa ID contendo "> e exibe badge Pendente para double opt-in', async () => {
    const maliciousId = '"><a href="https://evil.test" id="injected-sub-el">clique</a><span x="';
    listDocsMock.mockResolvedValueOnce({
      data: [
        {
          id: maliciousId,
          email: 'teste@exemplo.com',
          active: false,
          pending_confirmation: true,
          created_at: '2026-12-23T12:00:00.000Z',
        },
      ],
      error: null,
    });

    const container = document.createElement('div');
    await renderSubscribers(container);

    expect(container.querySelector('#injected-sub-el')).toBeNull();
    expect(container.querySelector('a[href="https://evil.test"]')).toBeNull();
    const toggleBtn = container.querySelector('.toggle-subscriber-btn');
    expect(toggleBtn.dataset.id).toBe(maliciousId);
    expect(container.textContent).toContain('Pendente');
  });
});
