/**
 * Unifica assinantes duplicados e move cada um para o documento cujo ID é o e-mail normalizado.
 *
 * Uso (sempre rode o dry-run antes):
 *   node --env-file=.env.local scripts/dedupe-subscribers.js --dry-run
 *   node --env-file=.env.local scripts/dedupe-subscribers.js
 *
 * Exige FIREBASE_ADMIN_EMAIL e FIREBASE_ADMIN_PASSWORD: as regras só liberam `subscribers` ao admin.
 */
import { fileURLToPath } from 'url';
import { getFirebaseConfig, installFirebaseNodeReferer, patchFirebaseAuthReferer } from './build-data-cache.js';

const BATCH_LIMIT = 400;

const byDate = (field) => (a, b) => String(a[field] || '').localeCompare(String(b[field] || ''));

/**
 * Calcula o que precisa mudar, sem gravar nada.
 * Regras: cancelamento feito pelo assinante prevalece; senão basta um cadastro ativo.
 * Os tokens descartados vão para `previous_tokens`, para os links já enviados continuarem valendo.
 *
 * @param {Array<{ id: string, data: object }>} docs
 */
export function planSubscriberDedupe(docs) {
  const groups = new Map();
  const skipped = [];

  for (const { id, data } of docs) {
    const email = String(data?.email || '').trim().toLowerCase();
    if (!email || email.includes('/')) {
      skipped.push(id);
      continue;
    }
    if (!groups.has(email)) groups.set(email, []);
    groups.get(email).push({ id, data });
  }

  const changes = [];
  for (const [email, entries] of groups) {
    if (entries.length === 1 && entries[0].id === email && entries[0].data.email === email) continue;

    // O documento canônico vem primeiro; é dele o token principal
    const ordered = [...entries].sort((a, b) => Number(b.id === email) - Number(a.id === email));
    const all = ordered.map((e) => e.data);
    const cancelled = all.filter((d) => d.active === false && d.unsubscribed_at);
    const active = !cancelled.length && all.some((d) => d.active === true);

    const tokens = [...new Set(all.flatMap((d) => [d.unsubscribe_token, ...(d.previous_tokens || [])]).filter(Boolean))];
    const merged = Object.assign({}, ...[...all].reverse(), { email, active });
    delete merged.id;

    const createdAt = [...all].sort(byDate('created_at')).find((d) => d.created_at)?.created_at;
    if (createdAt) merged.created_at = createdAt;
    if (tokens.length) merged.unsubscribe_token = tokens[0];
    if (tokens.length > 1) merged.previous_tokens = tokens.slice(1);
    merged.unsubscribed_at = cancelled.length
      ? [...cancelled].sort(byDate('unsubscribed_at')).at(-1).unsubscribed_at
      : null;
    if (active) {
      merged.deactivated_reason = null;
      merged.deactivated_at = null;
    }

    changes.push({
      email,
      data: merged,
      deleteIds: entries.map((e) => e.id).filter((id) => id !== email),
    });
  }

  // Inativos sem cancelamento podem ter sido desativados por falha de envio
  const inactiveWithoutUnsubscribe = [...groups]
    .filter(([, entries]) => entries.every((e) => e.data.active === false && !e.data.unsubscribed_at))
    .map(([email]) => email);

  return { changes, skipped, inactiveWithoutUnsubscribe };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const adminEmail = process.env.FIREBASE_ADMIN_EMAIL;
  const adminPassword = process.env.FIREBASE_ADMIN_PASSWORD;
  const firebaseConfig = getFirebaseConfig();

  if (!firebaseConfig.apiKey || !adminEmail || !adminPassword) {
    throw new Error('Defina as variáveis VITE_FIREBASE_*, FIREBASE_ADMIN_EMAIL e FIREBASE_ADMIN_PASSWORD.');
  }

  installFirebaseNodeReferer();
  const { initializeApp } = await import('firebase/app');
  const { getAuth, signInWithEmailAndPassword } = await import('firebase/auth');
  const { getFirestore, collection, getDocs, writeBatch, doc } = await import('firebase/firestore');

  const app = initializeApp(firebaseConfig);
  const db = getFirestore(app);
  await signInWithEmailAndPassword(patchFirebaseAuthReferer(getAuth(app)), adminEmail, adminPassword);

  const snapshot = await getDocs(collection(db, 'subscribers'));
  const { changes, skipped, inactiveWithoutUnsubscribe } = planSubscriberDedupe(
    snapshot.docs.map((d) => ({ id: d.id, data: d.data() }))
  );

  console.log(`[Dedupe] ${snapshot.docs.length} documentos; ${changes.length} assinante(s) a ajustar.`);
  for (const change of changes) {
    console.log(`  ${change.email}: ${change.data.active ? 'ativo' : 'inativo'}, remove [${change.deleteIds.join(', ') || '-'}]`);
  }
  if (skipped.length) console.warn(`[Dedupe] Ignorados (e-mail ausente ou inválido): ${skipped.join(', ')}`);
  if (inactiveWithoutUnsubscribe.length) {
    console.log(`[Dedupe] Inativos que nunca pediram cancelamento (confira): ${inactiveWithoutUnsubscribe.join(', ')}`);
  }

  if (dryRun) {
    console.log('[Dedupe] Dry-run: nada foi gravado.');
    return;
  }

  // Cada assinante é gravado e tem as cópias removidas no mesmo lote
  let batch = writeBatch(db);
  let operations = 0;
  for (const change of changes) {
    const size = 1 + change.deleteIds.length;
    if (operations + size > BATCH_LIMIT) {
      await batch.commit();
      batch = writeBatch(db);
      operations = 0;
    }
    batch.set(doc(db, 'subscribers', change.email), change.data);
    change.deleteIds.forEach((id) => batch.delete(doc(db, 'subscribers', id)));
    operations += size;
  }
  if (operations) await batch.commit();
  console.log('[Dedupe] Concluído.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Dedupe] Erro:', err.message);
      process.exit(1);
    });
}
