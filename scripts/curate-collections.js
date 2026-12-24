import crypto from 'crypto';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { curatedCollections, poemCurationMap } from '../src/data/collections.js';
import { getFirebaseConfig, installFirebaseNodeReferer, patchFirebaseAuthReferer } from './build-data-cache.js';

/**
 * Planeja de forma pura e aditiva a sincronização de coleções, vínculos em `collection_poems`
 * e o campo `collection_slugs` em todos os documentos de `poems`.
 *
 * @param {object} params
 * @param {Array<object>} params.existingCollections
 * @param {Array<object>} params.poems
 * @param {Array<object>} params.existingRelations
 * @param {Array<object>} [params.curatedCols=curatedCollections]
 * @param {Record<string, string|string[]>} [params.curationMap=poemCurationMap]
 * @returns {{
 *   collectionsToCreate: Array<object>,
 *   relationsToInsert: Array<{ collection_id: string, poem_id: string, poem_slug: string, col_slug: string }>,
 *   poemsToUpdate: Array<{ id: string, slug: string, title: string, collection_slugs: string[] }>,
 *   skippedRelations: number,
 *   notFoundSlugs: string[]
 * }}
 */
export function planCollectionCurationSync({
  existingCollections = [],
  poems = [],
  existingRelations = [],
  curatedCols = curatedCollections,
  curationMap = poemCurationMap
} = {}) {
  const colSlugToId = new Map();
  const colIdToSlug = new Map();

  for (const col of existingCollections) {
    if (col && col.slug && col.id) {
      colSlugToId.set(col.slug, col.id);
      colIdToSlug.set(col.id, col.slug);
    }
  }

  // Coleções renomeadas no painel: o slug antigo passa a valer como o atual
  const renamed = new Map();
  for (const col of existingCollections) {
    for (const oldSlug of col?.previous_slugs || []) {
      if (!colSlugToId.has(oldSlug)) renamed.set(oldSlug, col.slug);
    }
  }
  for (const cc of curatedCols) {
    if (!colSlugToId.has(cc.slug) && colIdToSlug.has(cc.id)) renamed.set(cc.slug, colIdToSlug.get(cc.id));
  }
  const currentSlug = (slug) => renamed.get(slug) || slug;

  const collectionsToCreate = [];
  for (const cc of curatedCols) {
    if (!colSlugToId.has(currentSlug(cc.slug))) {
      collectionsToCreate.push({
        id: cc.id,
        name: cc.name,
        slug: cc.slug,
        description: cc.description,
        image_url: cc.image_url ?? null
      });
      colSlugToId.set(cc.slug, cc.id);
      colIdToSlug.set(cc.id, cc.slug);
    }
  }

  const existingPairs = new Set();
  const poemIdToSlugs = new Map();

  for (const rel of existingRelations) {
    if (!rel || !rel.collection_id || !rel.poem_id) continue;
    existingPairs.add(`${rel.collection_id}::${rel.poem_id}`);
    const colSlug = colIdToSlug.get(rel.collection_id);
    if (colSlug) {
      if (!poemIdToSlugs.has(rel.poem_id)) poemIdToSlugs.set(rel.poem_id, new Set());
      poemIdToSlugs.get(rel.poem_id).add(colSlug);
    }
  }

  const poemBySlug = new Map();
  for (const p of poems) {
    if (p && p.slug) poemBySlug.set(p.slug, p);
    if (p && p.id && Array.isArray(p.collection_slugs)) {
      if (!poemIdToSlugs.has(p.id)) poemIdToSlugs.set(p.id, new Set());
      for (const s of p.collection_slugs) {
        if (typeof s === 'string' && s.trim()) {
          poemIdToSlugs.get(p.id).add(currentSlug(s.trim()));
        }
      }
    }
  }

  const relationsToInsert = [];
  const notFoundSlugs = [];
  let skippedRelations = 0;

  for (const [poemSlug, rawTarget] of Object.entries(curationMap)) {
    const poem = poemBySlug.get(poemSlug);
    if (!poem) {
      notFoundSlugs.push(poemSlug);
      continue;
    }

    const targetSlugs = Array.isArray(rawTarget) ? rawTarget : [rawTarget];
    for (const rawSlug of targetSlugs) {
      const targetColSlug = currentSlug(rawSlug);
      const colId = colSlugToId.get(targetColSlug);
      if (!colId) continue;

      const pairKey = `${colId}::${poem.id}`;
      if (existingPairs.has(pairKey)) {
        skippedRelations++;
      } else {
        existingPairs.add(pairKey);
        relationsToInsert.push({
          collection_id: colId,
          poem_id: poem.id,
          poem_slug: poem.slug,
          col_slug: targetColSlug
        });
      }

      if (!poemIdToSlugs.has(poem.id)) poemIdToSlugs.set(poem.id, new Set());
      poemIdToSlugs.get(poem.id).add(targetColSlug);
    }
  }

  // Também garante que poemas que já tinham collection_slugs mas faltavam em collection_poems fiquem consistentes
  for (const p of poems) {
    if (!p || !p.id || !Array.isArray(p.collection_slugs)) continue;
    for (const rawSlug of p.collection_slugs) {
      const s = currentSlug(rawSlug);
      const colId = colSlugToId.get(s);
      if (!colId) continue;
      const pairKey = `${colId}::${p.id}`;
      if (!existingPairs.has(pairKey)) {
        existingPairs.add(pairKey);
        relationsToInsert.push({
          collection_id: colId,
          poem_id: p.id,
          poem_slug: p.slug || '',
          col_slug: s
        });
      }
    }
  }

  const canonicalOrder = curatedCols.map(c => c.slug);
  const poemsToUpdate = [];

  for (const p of poems) {
    if (!p || !p.id) continue;
    const slugSet = poemIdToSlugs.get(p.id) || new Set();
    const targetArr = Array.from(slugSet).sort((a, b) => {
      const ia = canonicalOrder.indexOf(a);
      const ib = canonicalOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    const currentArr = Array.isArray(p.collection_slugs) ? p.collection_slugs : null;
    const isSame = Boolean(
      currentArr &&
      currentArr.length === targetArr.length &&
      currentArr.every((val, idx) => val === targetArr[idx])
    );

    if (!isSame && targetArr.length > 0) {
      poemsToUpdate.push({
        id: p.id,
        slug: p.slug || '',
        title: p.title || '',
        collection_slugs: targetArr
      });
    }
  }

  return {
    collectionsToCreate,
    relationsToInsert,
    poemsToUpdate,
    skippedRelations,
    notFoundSlugs
  };
}

function parseRestValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue?.values || []).map(parseRestValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue?.fields || {})) {
      out[k] = parseRestValue(val);
    }
    return out;
  }
  return null;
}

function parseRestDoc(docObj) {
  const id = String(docObj.name || '').split('/').pop();
  const fields = {};
  for (const [k, v] of Object.entries(docObj.fields || {})) {
    fields[k] = parseRestValue(v);
  }
  return { ...fields, id };
}

async function listRestDocuments(projectId, accessToken, collectionId, maskFields = []) {
  const docs = [];
  let pageToken = '';

  do {
    const params = new URLSearchParams({ pageSize: '300' });
    if (pageToken) params.set('pageToken', pageToken);
    for (const f of maskFields) {
      params.append('mask.fieldPaths', f);
    }

    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}?${params.toString()}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Firestore REST GET ${collectionId} falhou (${res.status}): ${body}`);
    }
    const json = await res.json();
    if (Array.isArray(json.documents)) {
      for (const d of json.documents) {
        docs.push(parseRestDoc(d));
      }
    }
    pageToken = json.nextPageToken || '';
  } while (pageToken);

  return docs;
}

async function commitRestOperations(projectId, accessToken, chunk, nowIso) {
  const baseDocPath = `projects/${projectId}/databases/(default)/documents`;
  const writes = chunk.map(op => {
    if (op.type === 'create_collection') {
      return {
        update: {
          name: `${baseDocPath}/collections/${op.col.id}`,
          fields: {
            id: { stringValue: op.col.id },
            name: { stringValue: op.col.name },
            slug: { stringValue: op.col.slug },
            description: { stringValue: op.col.description || '' },
            image_url: op.col.image_url ? { stringValue: op.col.image_url } : { nullValue: null },
            created_at: { stringValue: nowIso }
          }
        }
      };
    }

    if (op.type === 'insert_relation') {
      const autoId = crypto.randomBytes(15).toString('base64url').slice(0, 20);
      return {
        update: {
          name: `${baseDocPath}/collection_poems/${autoId}`,
          fields: {
            collection_id: { stringValue: op.rel.collection_id },
            poem_id: { stringValue: op.rel.poem_id }
          }
        },
        currentDocument: { exists: false }
      };
    }

    return {
      update: {
        name: `${baseDocPath}/poems/${op.poem.id}`,
        fields: {
          collection_slugs: {
            arrayValue: {
              values: op.poem.collection_slugs.map(s => ({ stringValue: s }))
            }
          }
        }
      },
      updateMask: { fieldPaths: ['collection_slugs'] },
      currentDocument: { exists: true }
    };
  });

  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ writes })
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Firestore REST commit falhou (${res.status}): ${body}`);
  }
}

function tryGetGcloudAccessToken() {
  try {
    const rawToken = execFileSync('gcloud', ['auth', 'print-access-token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    return rawToken || null;
  } catch {
    return null;
  }
}

export async function runCurateCollections({ dryRun = false } = {}) {
  console.log(`[Curate] Iniciando sincronização de coleções e poemas... (dryRun: ${dryRun})`);

  const firebaseConfig = getFirebaseConfig();
  const projectId = firebaseConfig.projectId || 'poemas-natanael';
  const hasWebAdminCreds = Boolean(process.env.FIREBASE_ADMIN_EMAIL && process.env.FIREBASE_ADMIN_PASSWORD);

  let gcloudToken = null;
  if (!hasWebAdminCreds) {
    gcloudToken = tryGetGcloudAccessToken();
  }

  let existingCollections = [];
  let poems = [];
  let existingRelations = [];
  let webDb = null;
  let webFns = null;

  if (gcloudToken) {
    console.log(`[Curate] Conectando ao Firestore (${projectId}) via REST v1 (gcloud OAuth)...`);
    [existingCollections, poems, existingRelations] = await Promise.all([
      listRestDocuments(projectId, gcloudToken, 'collections'),
      listRestDocuments(projectId, gcloudToken, 'poems', ['title', 'slug', 'status', 'collection_slugs']),
      listRestDocuments(projectId, gcloudToken, 'collection_poems')
    ]);
  } else {
    installFirebaseNodeReferer();
    const { initializeApp } = await import('firebase/app');
    const firestoreMod = await import('firebase/firestore');
    const app = initializeApp(firebaseConfig);
    webDb = firestoreMod.getFirestore(app);
    webFns = firestoreMod;

    if (hasWebAdminCreds) {
      const { getAuth, signInWithEmailAndPassword } = await import('firebase/auth');
      const auth = patchFirebaseAuthReferer(getAuth(app));
      await signInWithEmailAndPassword(auth, process.env.FIREBASE_ADMIN_EMAIL, process.env.FIREBASE_ADMIN_PASSWORD);
      console.log(`[Curate] Autenticado via Firebase Auth (${process.env.FIREBASE_ADMIN_EMAIL}).`);
    } else if (!dryRun) {
      throw new Error('Credenciais administrativas ausentes: autentique via gcloud auth login ou configure FIREBASE_ADMIN_EMAIL/FIREBASE_ADMIN_PASSWORD.');
    }

    const { collection, getDocs, query, where } = webFns;
    const poemsRef = hasWebAdminCreds
      ? collection(webDb, 'poems')
      : query(collection(webDb, 'poems'), where('status', '==', 'published'));
    const [colsSnap, poemsSnap, cpSnap] = await Promise.all([
      getDocs(collection(webDb, 'collections')),
      getDocs(poemsRef),
      getDocs(collection(webDb, 'collection_poems'))
    ]);
    existingCollections = colsSnap.docs.map(d => ({ ...d.data(), id: d.id }));
    poems = poemsSnap.docs.map(d => ({ ...d.data(), id: d.id }));
    existingRelations = cpSnap.docs.map(d => ({ ...d.data(), id: d.id }));
  }

  const plan = planCollectionCurationSync({
    existingCollections,
    poems,
    existingRelations
  });

  console.log('[Curate] Resumo do planejamento:');
  console.log(`  - Coleções no Firestore: ${existingCollections.length} (a criar: ${plan.collectionsToCreate.length})`);
  console.log(`  - Poemas lidos: ${poems.length} (a atualizar collection_slugs: ${plan.poemsToUpdate.length})`);
  console.log(`  - Vínculos collection_poems lidos: ${existingRelations.length} (novos a inserir: ${plan.relationsToInsert.length})`);
  if (plan.notFoundSlugs.length > 0) {
    console.warn(`  - Slugs não encontrados (${plan.notFoundSlugs.length}): ${plan.notFoundSlugs.join(', ')}`);
  }

  if (dryRun) {
    console.log('[Curate] Modo dryRun ativo. Nenhuma alteração gravada.');
    return { ...plan, dryRun: true };
  }

  if (plan.collectionsToCreate.length === 0 && plan.relationsToInsert.length === 0 && plan.poemsToUpdate.length === 0) {
    console.log('[Curate] Tudo já está 100% sincronizado. Nenhuma gravação necessária.');
    return { ...plan, dryRun: false };
  }

  const nowIso = new Date().toISOString();
  const operations = [
    ...plan.collectionsToCreate.map(col => ({ type: 'create_collection', col })),
    ...plan.relationsToInsert.map(rel => ({ type: 'insert_relation', rel })),
    ...plan.poemsToUpdate.map(poem => ({ type: 'update_poem', poem }))
  ];

  const batchSize = 400;
  for (let i = 0; i < operations.length; i += batchSize) {
    const chunk = operations.slice(i, i + batchSize);

    if (gcloudToken) {
      await commitRestOperations(projectId, gcloudToken, chunk, nowIso);
    } else {
      const { writeBatch, doc, collection } = webFns;
      const batch = writeBatch(webDb);
      for (const op of chunk) {
        if (op.type === 'create_collection') {
          batch.set(doc(webDb, 'collections', op.col.id), {
            ...op.col,
            created_at: nowIso
          });
        } else if (op.type === 'insert_relation') {
          batch.set(doc(collection(webDb, 'collection_poems')), {
            collection_id: op.rel.collection_id,
            poem_id: op.rel.poem_id
          });
        } else if (op.type === 'update_poem') {
          batch.update(doc(webDb, 'poems', op.poem.id), {
            collection_slugs: op.poem.collection_slugs
          });
        }
      }
      await batch.commit();
    }

    console.log(`[Curate] Gravadas ${Math.min(i + batchSize, operations.length)} de ${operations.length} operações...`);
  }

  console.log('[Curate] Sincronização concluída com sucesso!');
  return { ...plan, dryRun: false };
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  const isDryRun = process.argv.includes('--dry-run');
  runCurateCollections({ dryRun: isDryRun })
    .then(() => process.exit(0))
    .catch(err => {
      console.error('[Curate] Erro na execução:', err);
      process.exit(1);
    });
}
