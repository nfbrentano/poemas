import { db, getFirebaseAuth, getFirebaseStorage, getFirebaseFunctions } from '../../utils/firebase.js';
import { collection, query, where, orderBy, limit, startAfter, getCountFromServer, getDocs, getDoc, doc, setDoc, addDoc, updateDoc, deleteDoc, writeBatch } from 'firebase/firestore';
import { ref, uploadBytes } from 'firebase/storage';
import { httpsCallable } from 'firebase/functions';
import { invalidatePoemsCache } from '../../utils/poems-store.js';

// Acesso a dados do painel admin. As funções assíncronas devolvem { data, error }
// (sem lançar exceção) para que cada tela trate o erro como sempre tratou.

function setAdminFlag(on) {
  try {
    if (on) localStorage.setItem('has_admin_session', '1');
    else localStorage.removeItem('has_admin_session');
  } catch (_) {}
}

/** Usuário admin logado ou null. Mantém o flag local `has_admin_session` em dia. */
export async function getAdminSession() {
  const auth = await getFirebaseAuth();
  if (typeof auth.authStateReady === 'function') {
    await auth.authStateReady();
  }
  setAdminFlag(!!auth.currentUser);
  return auth.currentUser;
}

export async function signOutAdmin() {
  const auth = await getFirebaseAuth();
  await auth.signOut();
  setAdminFlag(false);
}

/**
 * Lista documentos. `where` é uma lista de [campo, operador, valor] e `orderBy` é [campo, 'asc' | 'desc'].
 * Com `single: true` devolve só o primeiro documento (ou null). Cada documento traz `id` do Firestore.
 * Atenção: `where: [['id', '==', x]]` filtra pelo CAMPO `id`, não pelo ID do documento.
 * Com `paged: true` (exige `limit`) devolve também `cursor`, a repassar em `after`, e `hasMore`.
 */
export async function listDocs(collectionName, { where: filters = [], orderBy: order, limit: max, after, paged = false, single = false } = {}) {
  try {
    const constraints = filters.map(([field, op, value]) => where(field, op, value));
    if (order) constraints.push(orderBy(order[0], order[1]));
    if (after) constraints.push(startAfter(after));
    // Na paginação, um documento a mais revela se há próxima página
    if (max) constraints.push(limit(paged ? max + 1 : max));
    const snapshot = await getDocs(query(collection(db, collectionName), ...constraints));
    const docs = paged && max ? snapshot.docs.slice(0, max) : snapshot.docs;
    const data = docs.map(d => ({ id: d.id, ...d.data() }));
    const page = paged ? { cursor: docs[docs.length - 1] ?? null, hasMore: snapshot.docs.length > docs.length } : {};
    return { data: single ? (data[0] ?? null) : data, error: null, ...page };
  } catch (error) {
    return { data: null, error };
  }
}

/** Total de documentos, contado no servidor (sem baixar os documentos). Devolve { data, error }. */
export async function countDocs(collectionName, { where: filters = [] } = {}) {
  try {
    const constraints = filters.map(([field, op, value]) => where(field, op, value));
    const snapshot = await getCountFromServer(query(collection(db, collectionName), ...constraints));
    return { data: snapshot.data().count, error: null };
  } catch (error) {
    return { data: null, error };
  }
}

/**
 * Busca um documento diretamente pelo seu ID real no Firestore. Devolve { data, error }.
 * data traz { id: docSnap.id, ...docSnap.data() } ou null se não existir.
 */
export async function getDocById(collectionName, id) {
  try {
    const docSnap = await getDoc(doc(db, collectionName, id));
    if (!docSnap.exists()) {
      return { data: null, error: null };
    }
    return { data: { id: docSnap.id, ...docSnap.data() }, error: null };
  } catch (error) {
    return { data: null, error };
  }
}

/** Cria um ou vários documentos. Com `id` no item grava com esse ID. Devolve o documento (ou lista) criado. */
export async function insertDocs(collectionName, payload) {
  try {
    const items = Array.isArray(payload) ? payload : [payload];
    const results = [];
    for (const item of items) {
      let docRef;
      if (item.id) {
        docRef = doc(db, collectionName, item.id);
        await setDoc(docRef, item);
      } else {
        docRef = await addDoc(collection(db, collectionName), item);
      }
      results.push({ id: docRef.id, ...item });
    }
    if (collectionName === 'poems' || collectionName === 'collection_poems') {
      invalidatePoemsCache();
    }
    return { data: Array.isArray(payload) ? results : results[0], error: null };
  } catch (error) {
    return { error };
  }
}

export async function updateDocById(collectionName, id, payload) {
  try {
    await updateDoc(doc(db, collectionName, id), payload);
    if (collectionName === 'poems' || collectionName === 'collection_poems') {
      invalidatePoemsCache();
    }
    return { error: null };
  } catch (error) {
    return { error };
  }
}

export async function deleteDocById(collectionName, id) {
  try {
    await deleteDoc(doc(db, collectionName, id));
    if (collectionName === 'poems' || collectionName === 'collection_poems') {
      invalidatePoemsCache();
    }
    return { error: null };
  } catch (error) {
    return { error };
  }
}

/** Remove todos os documentos de `collectionName` cujo `field` seja igual a `value`. */
export async function deleteDocsWhere(collectionName, field, value) {
  try {
    const snapshot = await getDocs(query(collection(db, collectionName), where(field, '==', value)));
    await Promise.all(snapshot.docs.map(d => deleteDoc(doc(db, collectionName, d.id))));
    if (collectionName === 'poems' || collectionName === 'collection_poems') {
      invalidatePoemsCache();
    }
    return { error: null };
  } catch (error) {
    return { error };
  }
}

/**
 * Remove um poema e todos os seus vínculos órfãos em `collection_poems` atomicamente via writeBatch.
 * @param {string} poemId
 * @returns {Promise<{ error: Error | null }>}
 */
export async function deletePoemWithRelations(poemId) {
  try {
    const snapshot = await getDocs(query(collection(db, 'collection_poems'), where('poem_id', '==', poemId)));
    const batch = writeBatch(db);
    batch.delete(doc(db, 'poems', poemId));
    snapshot.docs.forEach(d => {
      batch.delete(doc(db, 'collection_poems', d.id));
    });
    await batch.commit();
    invalidatePoemsCache();
    return { error: null };
  } catch (error) {
    return { error };
  }
}

/**
 * Remove uma coleção, seus vínculos em `collection_poems` e o slug correspondente de `poems.collection_slugs`.
 * @param {string} collectionId
 * @param {{ collectionSlug?: string }} [options]
 * @returns {Promise<{ error: Error | null }>}
 */
export async function deleteCollectionWithRelations(collectionId, { collectionSlug } = {}) {
  try {
    let slug = collectionSlug;
    if (!slug) {
      try {
        const colSnap = await getDoc(doc(db, 'collections', collectionId));
        if (colSnap && colSnap.exists()) {
          slug = colSnap.data()?.slug;
        }
      } catch (_) {}
    }

    const snapshot = await getDocs(query(collection(db, 'collection_poems'), where('collection_id', '==', collectionId)));
    const affectedPoemIds = [...new Set(snapshot.docs.map(d => d.data()?.poem_id).filter(Boolean))];

    const batch = writeBatch(db);
    snapshot.docs.forEach(d => {
      batch.delete(doc(db, 'collection_poems', d.id));
    });

    if (slug) {
      const nowIso = new Date().toISOString();
      for (const poemId of affectedPoemIds) {
        try {
          const pRef = doc(db, 'poems', poemId);
          const pSnap = await getDoc(pRef);
          if (pSnap && pSnap.exists()) {
            const currentSlugs = pSnap.data()?.collection_slugs || [];
            if (currentSlugs.includes(slug)) {
              batch.update(pRef, {
                collection_slugs: currentSlugs.filter(s => s !== slug),
                updated_at: nowIso
              });
            }
          }
        } catch (_) {}
      }
    }

    batch.delete(doc(db, 'collections', collectionId));
    await batch.commit();
    invalidatePoemsCache();
    return { error: null };
  } catch (error) {
    return { error };
  }
}

/**
 * Salva a coleção com um slug novo e troca o antigo em `poems.collection_slugs`.
 * Até 450 poemas é um único writeBatch; a coleção vai no último lote, para uma falha poder ser repetida.
 * @param {string} collectionId
 * @param {object} payload Campos da coleção, já com o slug novo
 * @param {string} oldSlug
 * @returns {Promise<{ error: Error | null }>}
 */
export async function renameCollectionSlug(collectionId, payload, oldSlug) {
  try {
    const snapshot = await getDocs(query(collection(db, 'poems'), where('collection_slugs', 'array-contains', oldSlug)));
    const nowIso = new Date().toISOString();
    const size = 450;
    let start = 0;
    do {
      const batch = writeBatch(db);
      snapshot.docs.slice(start, start + size).forEach(d => {
        const slugs = (d.data()?.collection_slugs || []).map(s => (s === oldSlug ? payload.slug : s));
        batch.update(doc(db, 'poems', d.id), { collection_slugs: [...new Set(slugs)], updated_at: nowIso });
      });
      start += size;
      if (start >= snapshot.docs.length) batch.update(doc(db, 'collections', collectionId), payload);
      await batch.commit();
    } while (start < snapshot.docs.length);
    invalidatePoemsCache();
    return { error: null };
  } catch (error) {
    return { error };
  }
}

/**
 * Substitui atomicamente todas as relações de uma coleção em `collection_poems`.
 * Deleta as relações anteriores e insere as novas em um único writeBatch (RNF03).
 * Sincroniza automaticamente o campo `collection_slugs` nos documentos de `poems` afetados (RF05).
 * @param {string} collectionId
 * @param {Array<{ poem_id: string, order?: number | null }>} relations
 * @param {Object} [options]
 * @param {string} [options.collectionSlug] Slug da coleção
 * @returns {Promise<{ error: Error | null }>}
 */
export async function replaceCollectionPoems(collectionId, relations = [], options = {}) {
  try {
    const snapshot = await getDocs(query(collection(db, 'collection_poems'), where('collection_id', '==', collectionId)));
    const previousPoemIds = snapshot.docs.map(d => d.data()?.poem_id).filter(Boolean);
    const currentPoemIds = relations.map(r => r.poem_id).filter(Boolean);

    let slug = options.collectionSlug;
    if (!slug) {
      try {
        const colSnap = await getDoc(doc(db, 'collections', collectionId));
        if (colSnap && colSnap.exists()) {
          slug = colSnap.data()?.slug;
        }
      } catch (_) {}
    }

    const batch = writeBatch(db);
    snapshot.docs.forEach(d => {
      batch.delete(doc(db, 'collection_poems', d.id));
    });
    relations.forEach(item => {
      const docRef = doc(collection(db, 'collection_poems'));
      batch.set(docRef, { ...item, collection_id: collectionId });
    });

    if (slug) {
      const removedPoemIds = previousPoemIds.filter(id => !currentPoemIds.includes(id));
      const addedPoemIds = currentPoemIds;

      for (const poemId of removedPoemIds) {
        try {
          const pRef = doc(db, 'poems', poemId);
          const pSnap = await getDoc(pRef);
          if (pSnap && pSnap.exists()) {
            const currentSlugs = pSnap.data()?.collection_slugs || [];
            if (currentSlugs.includes(slug)) {
              batch.update(pRef, {
                collection_slugs: currentSlugs.filter(s => s !== slug),
                updated_at: new Date().toISOString()
              });
            }
          }
        } catch (_) {}
      }

      for (const poemId of addedPoemIds) {
        try {
          const pRef = doc(db, 'poems', poemId);
          const pSnap = await getDoc(pRef);
          if (pSnap && pSnap.exists()) {
            const currentSlugs = pSnap.data()?.collection_slugs || [];
            if (!currentSlugs.includes(slug)) {
              batch.update(pRef, {
                collection_slugs: [...currentSlugs, slug],
                updated_at: new Date().toISOString()
              });
            }
          }
        } catch (_) {}
      }
    }

    await batch.commit();
    invalidatePoemsCache();
    return { error: null };
  } catch (error) {
    return { error };
  }
}

export async function uploadFile(bucket, fileName, file) {
  try {
    const storage = await getFirebaseStorage();
    await uploadBytes(ref(storage, `${bucket}/${fileName}`), file);
    return { data: { path: fileName }, error: null };
  } catch (error) {
    return { error };
  }
}

/** URL pública do arquivo. Mantém a codificação histórica (`%2F` codificado de novo). */
export function getPublicFileUrl(bucket, fileName) {
  return `https://firebasestorage.googleapis.com/v0/b/${import.meta.env.VITE_FIREBASE_STORAGE_BUCKET}/o/${encodeURIComponent(bucket + '%2F' + fileName)}?alt=media`;
}

// O cliente desiste em 70s por padrão; o envio da newsletter pode levar até o timeout da função (540s).
const CALLABLE_OPTIONS = { sendNewsletter: { timeout: 540000 } };

export async function callFunction(name, body) {
  try {
    const functions = await getFirebaseFunctions();
    const result = await httpsCallable(functions, name, CALLABLE_OPTIONS[name])(body);
    return { data: result.data, error: null };
  } catch (error) {
    return { error };
  }
}
