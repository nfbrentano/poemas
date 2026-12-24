import { reportError } from './error-reporter.js';

const EMOJIS = ['🕯️', '💧', '🌿', '🌙', '✨', '❤️'];

function getSessionId() {
  let id = localStorage.getItem('reaction_session_id');
  if (!id) {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      id = crypto.randomUUID();
    } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
      id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    if (id) {
      localStorage.setItem('reaction_session_id', id);
    }
  }
  return id;
}

export async function loadReactions(poemId) {
  let data = [];
  try {
    const { db } = await import('./firebase.js');
    const { collection, query, where, getDocs } = await import('firebase/firestore');
    const q = query(collection(db, 'poem_reactions'), where('poem_id', '==', poemId));
    const querySnapshot = await getDocs(q);
    querySnapshot.forEach((doc) => {
      data.push(doc.data());
    });
  } catch (_error) {
    return { counts: {}, userReactions: new Set() };
  }

  const sessionId = getSessionId();
  const counts = {};
  const userReactions = new Set();
  EMOJIS.forEach(e => counts[e] = 0);
  (data || []).forEach(row => {
    counts[row.emoji] = (counts[row.emoji] || 0) + 1;
    if (row.session_id === sessionId) userReactions.add(row.emoji);
  });
  return { counts, userReactions };
}

// ID determinístico (SHA-256) garante um único documento por poema + sessão + emoji (RF06).
export async function reactionDocId(poemId, sessionId, emoji) {
  const bytes = new TextEncoder().encode(`${poemId}:${sessionId}:${emoji}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function toggleReaction(poemId, emoji) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'offline';
  }
  const sessionId = getSessionId();
  if (!sessionId) {
    return null;
  }
  try {
    const { db } = await import('./firebase.js');
    const { doc, getDoc, setDoc } = await import('firebase/firestore');
    const id = await reactionDocId(poemId, sessionId, emoji);
    const reactionRef = doc(db, 'poem_reactions', id);
    const snap = await getDoc(reactionRef);

    if (snap.exists()) {
      return 'already_reacted';
    }
    try {
      await setDoc(reactionRef, { poem_id: poemId, emoji, session_id: sessionId });
      return 'added';
    } catch (writeError) {
      // Cliques simultâneos na mesma sessão disputam o mesmo ID (regras negam update anônimo)
      if (writeError?.code === 'already-exists' || writeError?.code === 'permission-denied') {
        const retrySnap = await getDoc(reactionRef).catch(() => null);
        if (retrySnap?.exists()) {
          return 'already_reacted';
        }
      }
      throw writeError;
    }
  } catch (error) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return 'offline';
    }
    console.error('Error toggling reaction:', error);
    reportError(error, {
      category: 'firestore',
      severity: 'error',
      context: { action: 'toggleReaction', poemId }
    });
    return null;
  }
}

export { EMOJIS };
