import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let mockGetDocs = vi.fn();
let mockGetDoc = vi.fn();
let mockSetDoc = vi.fn();

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ name })),
  query: vi.fn((col, ...constraints) => ({ col, constraints })),
  where: vi.fn((field, op, val) => ({ field, op, val })),
  doc: vi.fn((_db, col, id) => ({ col, id })),
  getDocs: (...args) => mockGetDocs(...args),
  getDoc: (...args) => mockGetDoc(...args),
  setDoc: (...args) => mockSetDoc(...args),
}));

vi.mock('./firebase.js', () => ({
  db: { __db: true },
}));

vi.mock('./error-reporter.js', () => ({
  reportError: vi.fn(),
}));

import { toggleReaction, loadReactions, reactionDocId } from './reactions.js';

describe('reactions.js (RF03, RF06, CA03, CA06)', () => {
  let originalOnLine;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    originalOnLine = navigator.onLine;
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
  });

  it('reactionDocId gera SHA-256 determinístico (hex minúsculo, 64 chars) para poema + sessão + emoji', async () => {
    const id1 = await reactionDocId('poem-1', 'sessao-abc', '🕯️');
    const id2 = await reactionDocId('poem-1', 'sessao-abc', '🕯️');
    const id3 = await reactionDocId('poem-1', 'sessao-abc', '❤️');
    expect(id1).toMatch(/^[0-9a-f]{64}$/);
    expect(id1).toBe(id2);
    expect(id1).not.toBe(id3);
  });

  it('retorna offline quando desconectado da rede', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const res = await toggleReaction('poem-1', '🕯️');
    expect(res).toBe('offline');
    expect(mockSetDoc).not.toHaveBeenCalled();
  });

  it('adiciona reação via setDoc com ID determinístico quando usuário ainda não reagiu (retorna "added")', async () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    localStorage.setItem('reaction_session_id', 'sessao-1');
    mockGetDoc.mockResolvedValueOnce({ exists: () => false });
    mockSetDoc.mockResolvedValueOnce();

    const expectedId = await reactionDocId('poem-1', 'sessao-1', '🕯️');
    const res = await toggleReaction('poem-1', '🕯️');
    expect(res).toBe('added');
    expect(mockSetDoc).toHaveBeenCalledWith(
      { col: 'poem_reactions', id: expectedId },
      { poem_id: 'poem-1', emoji: '🕯️', session_id: 'sessao-1' }
    );
  });

  it('CT06 / CA06: reação repetida na mesma sessão retorna "already_reacted" e mantém um único documento', async () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    localStorage.setItem('reaction_session_id', 'sessao-1');
    const store = new Map();
    mockGetDoc.mockImplementation(async (ref) => ({ exists: () => store.has(ref.id) }));
    mockSetDoc.mockImplementation(async (ref, data) => { store.set(ref.id, data); });

    const first = await toggleReaction('poem-1', '🕯️');
    const second = await toggleReaction('poem-1', '🕯️');

    expect(first).toBe('added');
    expect(second).toBe('already_reacted');
    expect(store.size).toBe(1);
  });

  it('trata corrida simultânea (permission-denied com documento já existente) como "already_reacted"', async () => {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    localStorage.setItem('reaction_session_id', 'sessao-race');
    mockGetDoc
      .mockResolvedValueOnce({ exists: () => false })
      .mockResolvedValueOnce({ exists: () => true });
    mockSetDoc.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));

    const res = await toggleReaction('poem-1', '✨');
    expect(res).toBe('already_reacted');
  });

  it('loadReactions contabiliza contagens e identifica reações da sessão atual', async () => {
    localStorage.setItem('reaction_session_id', 'sessao-atual');
    const mockDocs = [
      { data: () => ({ poem_id: 'poem-1', emoji: '🕯️', session_id: 'sessao-atual' }) },
      { data: () => ({ poem_id: 'poem-1', emoji: '🕯️', session_id: 'outra-sessao' }) },
      { data: () => ({ poem_id: 'poem-1', emoji: '❤️', session_id: 'outra-sessao' }) },
    ];
    mockGetDocs.mockResolvedValueOnce({
      forEach: (cb) => mockDocs.forEach(cb),
    });

    const { counts, userReactions } = await loadReactions('poem-1');
    expect(counts['🕯️']).toBe(2);
    expect(counts['❤️']).toBe(1);
    expect(counts['🌙']).toBe(0);
    expect(userReactions.has('🕯️')).toBe(true);
    expect(userReactions.has('❤️')).toBe(false);
  });
});
