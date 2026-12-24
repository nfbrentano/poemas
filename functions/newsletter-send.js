const crypto = require("crypto");
const {
  escapeHtml,
  formatPoemPlainText,
  formatPoemContentHtml,
} = require("./newsletter-helpers");

// Envio da newsletter. Sem dependência de firebase-functions para ser testável isoladamente.

const BATCH_SIZE = 5;
const ALREADY_EXISTS = 6; // código gRPC de `create()` em documento existente

const FATAL_RESPONSE_CODES = [421, 454, 530, 534, 535];
// 4.7.x: limite de taxa/login; 5.4.5: cota diária do Gmail
const FATAL_STATUS = /\b(4\.7\.\d+|5\.4\.5)\b/;
// 5.1.x que dizem respeito ao destinatário (5.1.7 e 5.1.8 são do remetente)
const BAD_RECIPIENT_STATUS = /\b5\.1\.(1|2|3|6|10)\b/;
const ENHANCED_STATUS = /\b[245]\.\d{1,3}\.\d{1,3}\b/;

/**
 * Classifica um erro de SMTP.
 * - `fatal`: autenticação ou cota; nenhum outro envio vai funcionar.
 * - `permanent`: o endereço do destinatário foi recusado em definitivo.
 * - `transient`: qualquer outra coisa; o assinante não é alterado.
 */
function classifySmtpError(error) {
  const code = Number(error?.responseCode) || 0;
  const text = `${error?.response || ""} ${error?.message || ""}`;

  if (error?.code === "EAUTH" || FATAL_RESPONSE_CODES.includes(code) || FATAL_STATUS.test(text)) {
    return "fatal";
  }
  if (code >= 500) {
    if (BAD_RECIPIENT_STATUS.test(text)) return "permanent";
    if (!ENHANCED_STATUS.test(text) && error?.command === "RCPT TO" && (code === 550 || code === 553)) {
      return "permanent";
    }
  }
  return "transient";
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function recipientKey(email) {
  return crypto.createHash("sha256").update(normalizeEmail(email)).digest("hex");
}

function buildUnsubscribeApiUrl(projectId) {
  return `https://southamerica-east1-${projectId || "poemas-natanael"}.cloudfunctions.net/unsubscribeNewsletter`;
}

/**
 * Monta a mensagem para um destinatário. Sem token (envio a quem não é assinante),
 * o e-mail sai sem link nem cabeçalhos de cancelamento.
 */
function buildMailOptions({ poem, recipient, sender, siteUrl, unsubscribeApiUrl }) {
  const poemUrl = `${siteUrl}/poema/${poem.slug}`;
  const safeToken = recipient.unsubscribe_token
    ? encodeURIComponent(recipient.unsubscribe_token)
    : "";
  const poemContentHtml = formatPoemContentHtml(poem.content);
  const escapedPoemTitle = escapeHtml(poem.title || "");
  const unsubscribeHtml = safeToken
    ? `              <p style="margin: 20px 0 0; font-size: 12px; color: #444444;">
                <a href="${siteUrl}/unsubscribe?token=${safeToken}" style="color: #666666; text-decoration: underline;">Não quer mais receber estes e-mails? Cancelar inscrição</a>
              </p>
`
    : "";

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin: 0; padding: 0; background-color: #050505; font-family: Georgia, serif;">
  <table width="100%" cellspacing="0" cellpadding="0" style="background-color: #050505;">
    <tr>
      <td align="center" style="padding: 40px 20px;">
        <table width="600" style="max-width: 600px; width: 100%;">
          <tr>
            <td style="text-align: center; padding-bottom: 40px; border-bottom: 1px solid #1a1a1a;">
              <p style="margin: 0; font-family: sans-serif; font-size: 11px; letter-spacing: 3px; text-transform: uppercase; color: #666666;">Novo poema publicado</p>
            </td>
          </tr>
          <tr>
            <td style="text-align: center; padding: 60px 20px 20px;">
              <h1 style="margin: 0; font-size: 36px; font-weight: 400; color: #e2e2e2; line-height: 1.2;">${escapedPoemTitle}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding: 0 40px;">
              <p style="margin: 1.5em 0; font-size: 18px; line-height: 2; color: #e2e2e2;">${poemContentHtml}</p>
            </td>
          </tr>
          <tr>
            <td style="text-align: center; padding: 60px 20px 40px;">
              <a href="${poemUrl}" style="display: inline-block; padding: 14px 32px; font-family: sans-serif; font-size: 13px; letter-spacing: 1px; text-transform: uppercase; color: #050505; background-color: #e2e2e2; text-decoration: none; border-radius: 2px;">Ler no site</a>
            </td>
          </tr>
          <tr>
            <td style="text-align: center; padding: 40px 20px; border-top: 1px solid #1a1a1a;">
              <p style="margin: 0 0 8px; font-size: 16px; font-style: italic; color: #666666;">Natanael Fernando Gatti Brentano</p>
${unsubscribeHtml}            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textUnsubscribe = safeToken
    ? `\nCancelar inscrição: ${siteUrl}/unsubscribe?token=${safeToken}`
    : "";

  return {
    from: `"${sender.name}" <${sender.address}>`,
    to: recipient.email,
    subject: `${poem.title} — novo poema`,
    html,
    text: `${poem.title}\n\n${formatPoemPlainText(poem.content)}\n\n---\nLeia no site: ${poemUrl}${textUnsubscribe}`,
    headers: safeToken
      ? {
          "List-Unsubscribe": `<${unsubscribeApiUrl}?token=${safeToken}>, <mailto:${sender.address}?subject=Unsubscribe%20${safeToken}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        }
      : {},
  };
}

/**
 * Reserva o destinatário na campanha antes do envio, para que reenvios e execuções
 * simultâneas não dupliquem. Retorna `claimed`, `sent` ou `pending`.
 */
async function claimRecipient(ref, nowIso) {
  try {
    await ref.create({ status: "sending", claimed_at: nowIso });
    return "claimed";
  } catch (error) {
    if (error?.code !== ALREADY_EXISTS) throw error;
    const snap = await ref.get();
    return snap.data()?.status === "sent" ? "sent" : "pending";
  }
}

/**
 * Envia o poema aos destinatários.
 *
 * Com `campaignRef`, quem já recebeu é pulado. Um endereço que ficou reservado sem
 * confirmação (função interrompida no meio) também é pulado e contado em `pendingCount`:
 * não há como saber se o e-mail saiu.
 */
async function sendCampaign({
  recipients,
  buildMail,
  transporter,
  campaignRef = null,
  logger = console,
}) {
  const result = {
    total: recipients.length,
    successCount: 0,
    failCount: 0,
    skippedCount: 0,
    pendingCount: 0,
    deactivatedCount: 0,
    abortError: null,
  };
  let firstError = null;

  // Falha de login aparece aqui, antes de qualquer envio
  if (typeof transporter.verify === "function") {
    try {
      await transporter.verify();
    } catch (error) {
      result.abortError = error;
      return result;
    }
  }

  const sendOne = async (recipient) => {
    const ref = campaignRef
      ? campaignRef.collection("recipients").doc(recipientKey(recipient.email))
      : null;

    if (ref) {
      const claim = await claimRecipient(ref, new Date().toISOString());
      if (claim === "sent") {
        result.skippedCount++;
        return;
      }
      if (claim === "pending") {
        result.pendingCount++;
        return;
      }
    }

    try {
      const info = await transporter.sendMail(buildMail(recipient));
      if (info?.rejected?.length) {
        throw Object.assign(new Error("Destinatário recusado."), info.rejectedErrors?.[0]);
      }
    } catch (error) {
      result.failCount++;
      firstError = firstError || error;
      logger.error(`Falha ao enviar para ${recipient.email}:`, error);
      // Libera a reserva para o reenvio tentar de novo
      if (ref) {
        await ref.delete().catch((dbError) => {
          logger.error(`Falha ao liberar reserva de ${recipient.email}:`, dbError);
        });
      }

      const kind = classifySmtpError(error);
      if (kind === "fatal") {
        result.abortError = result.abortError || error;
      } else if (kind === "permanent" && recipient.ref) {
        try {
          await recipient.ref.update({
            active: false,
            deactivated_reason: String(error.response || error.message).slice(0, 300),
            deactivated_at: new Date().toISOString(),
          });
          result.deactivatedCount++;
        } catch (dbError) {
          logger.error(`Falha ao desativar assinante ${recipient.email}:`, dbError);
        }
      }
      return;
    }

    result.successCount++;
    if (ref) {
      try {
        await ref.update({ status: "sent", sent_at: new Date().toISOString() });
      } catch (error) {
        logger.error(`E-mail enviado, mas não registrado para ${recipient.email}:`, error);
      }
    }
  };

  for (let i = 0; i < recipients.length && !result.abortError; i += BATCH_SIZE) {
    const settled = await Promise.allSettled(recipients.slice(i, i + BATCH_SIZE).map(sendOne));
    // Erros fora do SMTP (registro da campanha) também contam como falha
    for (const item of settled) {
      if (item.status === "rejected") {
        result.failCount++;
        firstError = firstError || item.reason;
        logger.error("Erro ao registrar destinatário na campanha:", item.reason);
      }
    }
  }

  result.firstError = firstError;
  return result;
}

async function fetchActiveSubscribers(dbInstance) {
  const snapshot = await dbInstance.collection("subscribers").where("active", "==", true).get();
  const subscribers = [];
  snapshot.forEach((doc) => {
    subscribers.push({ ...doc.data(), ref: doc.ref });
  });
  return subscribers;
}

/**
 * Envia um poema a todos os assinantes ativos, com o registro por destinatário da campanha
 * e o histórico em `email_campaign_logs`. Usado pelo publicador agendado.
 */
async function sendPoemNewsletter({
  dbInstance,
  poemId,
  sender,
  siteUrl,
  unsubscribeApiUrl,
  createTransporter,
  logger = console,
  createdAtValue = null,
}) {
  const poemDoc = await dbInstance.collection("poems").doc(poemId).get();
  if (!poemDoc.exists) throw new Error("Poema não encontrado.");
  const poem = poemDoc.data();

  const recipients = await fetchActiveSubscribers(dbInstance);
  if (recipients.length === 0) {
    return { total: 0, successCount: 0, failCount: 0, skippedCount: 0, pendingCount: 0, abortError: null };
  }

  const transporter = createTransporter();
  let result;
  try {
    result = await sendCampaign({
      recipients,
      transporter,
      logger,
      campaignRef: dbInstance.collection("newsletter_campaigns").doc(poemId),
      buildMail: (recipient) => buildMailOptions({ poem, recipient, sender, siteUrl, unsubscribeApiUrl }),
    });
  } finally {
    transporter.close?.();
  }

  const counts = `Sucesso: ${result.successCount}, Falhas: ${result.failCount}, Já recebido: ${result.skippedCount}, Sem confirmação: ${result.pendingCount}.`;
  try {
    await dbInstance.collection("email_campaign_logs").add({
      poem_id: poemId,
      channel: "newsletter",
      status: !result.abortError && (result.successCount > 0 || result.failCount === 0) ? "success" : "failed",
      type: "newsletter",
      target_email: null,
      success_count: result.successCount,
      fail_count: result.failCount,
      details: `Publicação agendada. ${counts}`,
      created_at: createdAtValue || new Date().toISOString(),
    });
  } catch (error) {
    // O envio já aconteceu: falhar aqui não pode provocar reenvio
    logger.error("Falha ao gravar histórico de campanha:", error);
  }

  return result;
}

module.exports = {
  fetchActiveSubscribers,
  sendPoemNewsletter,
  classifySmtpError,
  recipientKey,
  buildUnsubscribeApiUrl,
  buildMailOptions,
  sendCampaign,
};
