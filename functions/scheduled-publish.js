const { logBackendFunctionError } = require("./error-logger");

// Publicador de poemas agendados. Sem dependência de firebase-functions para ser testável isoladamente.
//
// Cada execução: (1) promove os vencidos, (2) dispara o rebuild do site e (3) envia as notificações.
// As três etapas ficam registradas no próprio poema, então uma falha é retomada na execução seguinte:
// - `deploy_pending`: publicado, mas o rebuild ainda não foi aceito pelo GitHub;
// - `notify_retry_since`: publicado pelo publicador, com newsletter/push ainda por enviar;
// - `notify_lock_until`: envio em andamento, para execuções simultâneas não duplicarem.

const TASK = "publishScheduledPoems";
const HOUR_MS = 60 * 60 * 1000;
const OVERDUE_LIMIT_MS = 24 * HOUR_MS; // acima disso publica sem avisar, e para de repetir envios
const NOTIFY_LOCK_MS = 10 * 60 * 1000; // maior que o timeout da função (540s)

function isDue(poem, now) {
  if (!poem || poem.status !== "scheduled" || !poem.scheduled_at) return false;
  const scheduledMs = new Date(poem.scheduled_at).getTime();
  return !Number.isNaN(scheduledMs) && scheduledMs <= now.getTime();
}

function getDueScheduledPoems(poems, now = new Date()) {
  if (!Array.isArray(poems)) return [];
  return poems.filter((poem) => isDue(poem, now));
}

/**
 * Campos gravados na promoção. `published_at` preserva o horário agendado; as flags de
 * notificação continuam ligadas até o envio dar certo.
 */
function preparePromotionPayload(poem, now = new Date()) {
  const nowIso = now.toISOString();
  const payload = {
    status: "published",
    published_at: poem.scheduled_at || nowIso,
    updated_at: nowIso,
    deploy_pending: true,
  };

  if (!poem.notify_newsletter_on_publish && !poem.notify_push_on_publish) return payload;

  const overdueMs = now.getTime() - new Date(poem.scheduled_at || nowIso).getTime();
  if (overdueMs > OVERDUE_LIMIT_MS) {
    return {
      ...payload,
      notify_newsletter_on_publish: false,
      notify_push_on_publish: false,
      notify_retry_since: null,
      notify_skipped_reason: "overdue_more_than_24h",
      notify_skipped_at: nowIso,
    };
  }

  return { ...payload, notify_retry_since: nowIso };
}

/** Newsletter só conta como enviada se ninguém ficou para trás (o reenvio pula quem já recebeu). */
function isNewsletterDelivered(result) {
  return Boolean(result) && !result.abortError && !result.failCount;
}

/** Push não tem registro por inscrição: só repete quando ninguém recebeu, para não duplicar. */
function isPushDelivered(result) {
  return Boolean(result) && !(result.sent === 0 && result.unexpectedErrors > 0);
}

function describeNewsletterFailure(result) {
  if (result?.abortError) return `Newsletter abortada: ${result.abortError.message}`;
  return `Newsletter com ${result?.failCount || 0} falha(s): ${result?.firstError?.message || "sem detalhe"}`;
}

/** Dispara o workflow de deploy (token fine-grained com "Actions: read and write"). */
async function dispatchDeployWorkflow({
  token,
  fetchImpl = fetch,
  repo = "nfbrentano/poemas",
  workflow = "deploy.yml",
  ref = "main",
}) {
  if (!token) throw new Error("GH_DISPATCH_TOKEN não configurado.");
  const response = await fetchImpl(
    `https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token.trim()}`,
        "Content-Type": "application/json",
        "User-Agent": "poemas-scheduled-publish",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref }),
    }
  );
  if (!response.ok) {
    throw new Error(`Falha ao disparar ${workflow}: HTTP ${response.status}`);
  }
}

/** Promove um poema dentro de uma transação: duas execuções não publicam o mesmo poema duas vezes. */
async function promotePoem(db, ref, now) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || !isDue(snap.data(), now)) return null;
    const payload = preparePromotionPayload(snap.data(), now);
    tx.update(ref, payload);
    return { ...snap.data(), ...payload };
  });
}

/** Reserva o envio das notificações de um poema. Devolve `null` quando não há nada a fazer. */
async function claimNotifications(db, ref, now) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const poem = snap.exists ? snap.data() : null;
    if (!poem || !poem.notify_retry_since) return null;

    // Voltou para rascunho/agendado, ou já não há o que enviar
    const nothingToSend = !poem.notify_newsletter_on_publish && !poem.notify_push_on_publish;
    if (poem.status !== "published" || nothingToSend) {
      tx.update(ref, { notify_retry_since: null, notify_lock_until: null });
      return null;
    }

    if (poem.notify_lock_until && new Date(poem.notify_lock_until) > now) return null;

    if (now.getTime() - new Date(poem.notify_retry_since).getTime() > OVERDUE_LIMIT_MS) {
      // As flags ficam ligadas: nada foi enviado
      tx.update(ref, {
        notify_retry_since: null,
        notify_lock_until: null,
        notify_skipped_reason: "retry_window_expired",
        notify_skipped_at: now.toISOString(),
      });
      return { expired: true, poem };
    }

    tx.update(ref, { notify_lock_until: new Date(now.getTime() + NOTIFY_LOCK_MS).toISOString() });
    return { expired: false, poem };
  });
}

/**
 * @param {object} options
 * @param {object} options.db Firestore do Admin SDK
 * @param {Function} options.sendNewsletter `(poemId) => resultado de sendCampaign`
 * @param {Function} options.sendPush `(poemId) => resultado de sendPushForPoem`
 * @param {Function} options.dispatchDeploy `() => Promise<void>`
 * @returns {Promise<{ published: string[], skippedNotifications: string[], deployDispatched: boolean, errors: Array<object> }>}
 */
async function runScheduledPublish({
  db,
  sendNewsletter,
  sendPush,
  dispatchDeploy,
  now = new Date(),
  logger = console,
  logErrorFn = logBackendFunctionError,
}) {
  const nowIso = now.toISOString();
  const poems = db.collection("poems");
  const result = { published: [], skippedNotifications: [], deployDispatched: false, errors: [] };

  const fail = async (phase, error, poemId = null, category = "runtime") => {
    logger.error(`[${TASK}] Falha em ${phase}${poemId ? ` (${poemId})` : ""}:`, error);
    result.errors.push({ phase, poemId, error: error.message });
    await logErrorFn(db, error, {
      logger,
      category,
      severity: "error",
      route_or_task: TASK,
      context: { phase, poemId },
    });
  };

  // 1. Promoção
  try {
    const scheduled = await poems.where("status", "==", "scheduled").get();
    for (const doc of scheduled.docs) {
      if (!isDue(doc.data(), now)) continue;
      try {
        const poem = await promotePoem(db, doc.ref, now);
        if (!poem) continue;
        result.published.push(doc.id);
        if (poem.notify_skipped_at === nowIso) result.skippedNotifications.push(doc.id);
        logger.info?.(`[${TASK}] Publicado: ${poem.slug}`);
      } catch (error) {
        await fail("promote", error, doc.id);
      }
    }
  } catch (error) {
    await fail("query_scheduled", error);
  }

  // 2. Rebuild antes das notificações, para o site estar o mais perto possível de pronto
  try {
    const pending = await poems.where("deploy_pending", "==", true).get();
    if (pending.docs.length > 0) {
      await dispatchDeploy();
      result.deployDispatched = true;
      await Promise.all(pending.docs.map((doc) => doc.ref.update({ deploy_pending: false })));
    }
  } catch (error) {
    await fail("deploy", error, null, "network");
  }

  // 3. Notificações
  try {
    const pending = await poems.where("notify_retry_since", ">", "").get();
    for (const doc of pending.docs) {
      try {
        const claim = await claimNotifications(db, doc.ref, now);
        if (!claim) continue;
        if (claim.expired) {
          await fail("notify_expired", new Error("Notificação não enviada em 24h; envie pelo painel."), doc.id);
          continue;
        }

        let allDelivered = true;
        const channels = [
          {
            phase: "newsletter",
            flag: "notify_newsletter_on_publish",
            sentAt: "newsletter_sent_at",
            category: "smtp",
            send: sendNewsletter,
            delivered: isNewsletterDelivered,
            describe: describeNewsletterFailure,
          },
          {
            phase: "push",
            flag: "notify_push_on_publish",
            sentAt: "push_sent_at",
            category: "network",
            send: sendPush,
            delivered: isPushDelivered,
            describe: (res) => `Web Push sem entregas (${res?.failed || 0} falha(s)).`,
          },
        ];

        for (const channel of channels) {
          if (!claim.poem[channel.flag]) continue;
          try {
            const res = await channel.send(doc.id);
            if (!channel.delivered(res)) throw new Error(channel.describe(res));
            // Gravado logo após cada envio: uma queda no canal seguinte não repete este
            await doc.ref.update({ [channel.flag]: false, [channel.sentAt]: nowIso });
          } catch (error) {
            allDelivered = false;
            await fail(channel.phase, error, doc.id, channel.category);
          }
        }

        await doc.ref.update({
          notify_lock_until: null,
          ...(allDelivered ? { notify_retry_since: null } : {}),
        });
      } catch (error) {
        await fail("notify", error, doc.id);
      }
    }
  } catch (error) {
    await fail("query_notifications", error);
  }

  return result;
}

module.exports = {
  OVERDUE_LIMIT_MS,
  getDueScheduledPoems,
  preparePromotionPayload,
  isNewsletterDelivered,
  isPushDelivered,
  dispatchDeployWorkflow,
  runScheduledPublish,
};
