const crypto = require("crypto");

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function normalizeNewsletterPoemContent(content) {
  if (!content || typeof content !== "string") return "";

  let text = content.replace(/\r\n?/g, "\n");
  let prev;
  do {
    prev = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  } while (text !== prev);

  do {
    prev = text;
    text = text.replace(/<(strong|em)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_, rawTag, inner) => {
      const tag = rawTag.toLowerCase();
      const withNewlines = inner.replace(/<br\s*\/?>/gi, "\n");
      if (!withNewlines.includes("\n")) {
        const trimmed = withNewlines.trim();
        if (!trimmed) return withNewlines.length > 0 ? " " : "";
        const leading = withNewlines.match(/^\s*/)[0];
        const trailing = withNewlines.match(/\s*$/)[0];
        return `${leading}<${tag}>${trimmed}</${tag}>${trailing}`;
      }
      return withNewlines
        .split("\n")
        .map((part) => {
          const trimmed = part.trim();
          return trimmed ? `<${tag}>${trimmed}</${tag}>` : "";
        })
        .join("\n");
    });
  } while (text !== prev);

  text = text
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(?:pre|p|div)\b[^>]*>/gi, "\n\n")
    .replace(/<\/?(?:span|a)\b[^>]*>/gi, "");

  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n\s*\n/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function formatPoemPlainText(content) {
  return normalizeNewsletterPoemContent(content).replace(/<\/?(?:strong|em)>/gi, "");
}

function formatPoemContentHtml(content) {
  const normalized = normalizeNewsletterPoemContent(content || "");
  let safeContent = escapeHtml(normalized);
  let prev;
  do {
    prev = safeContent;
    safeContent = safeContent.replace(
      /&lt;(strong|em)&gt;([\s\S]*?)&lt;\/\1&gt;/g,
      "<$1>$2</$1>"
    );
  } while (safeContent !== prev);

  return safeContent
    .replace(/\r\n/g, "\n")
    .replace(/\n\n+/g, '</p><p style="margin: 1.5em 0; font-size: 18px; line-height: 2; color: #e2e2e2;">')
    .replace(/\n/g, "<br>");
}

function isValidEmail(email) {
  if (typeof email !== "string" || email.length === 0 || email.length > 254) {
    return false;
  }
  if (/\s/.test(email)) {
    return false;
  }
  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) {
    return false;
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  if (!local || !domain) {
    return false;
  }
  const dotIndex = domain.lastIndexOf(".");
  return dotIndex > 0 && dotIndex < domain.length - 1;
}

const DEFAULT_RATE_LIMIT_MAX = 5;
const DEFAULT_RATE_LIMIT_EMAIL_MAX = 3;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const NEUTRAL_SUBSCRIBE_MESSAGE = "Se este e-mail ainda não estiver inscrito, enviamos um link de confirmação. Verifique sua caixa de entrada.";

function generateToken(cryptoModule = crypto) {
  return typeof cryptoModule.randomUUID === "function"
    ? cryptoModule.randomUUID()
    : cryptoModule.randomBytes(16).toString("hex");
}

function getClientIp(req) {
  const forwarded = req?.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return String(req?.ip || req?.socket?.remoteAddress || "unknown").trim();
}

function hashRateLimitKey(raw, cryptoModule = crypto) {
  return cryptoModule.createHash("sha256").update(String(raw || "unknown")).digest("hex");
}

/**
 * Controle simples de limite de taxa persistido em `rate_limits/{key}`.
 * Usa transação quando disponível (Firestore real) e fallback simples em mocks.
 */
async function checkRateLimit({
  dbInstance,
  key,
  maxRequests = DEFAULT_RATE_LIMIT_MAX,
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
  nowMs = Date.now(),
}) {
  const docRef = dbInstance.collection("rate_limits").doc(key);

  const applyWindow = (data) => {
    const startMs = Number(data?.window_start_ms) || 0;
    const count = Number(data?.count) || 0;
    const windowExpired = !data || (nowMs - startMs) >= windowMs;

    if (windowExpired) {
      const next = {
        count: 1,
        window_start_ms: nowMs,
        expires_at: new Date(nowMs + windowMs).toISOString(),
      };
      return {
        next,
        result: { allowed: true, remaining: Math.max(0, maxRequests - 1), retryAfterSeconds: 0 },
      };
    }

    if (count >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (nowMs - startMs)) / 1000));
      return {
        next: null,
        result: { allowed: false, remaining: 0, retryAfterSeconds },
      };
    }

    const nextCount = count + 1;
    const next = {
      count: nextCount,
      window_start_ms: startMs,
      expires_at: data.expires_at || new Date(startMs + windowMs).toISOString(),
    };
    return {
      next,
      result: { allowed: true, remaining: Math.max(0, maxRequests - nextCount), retryAfterSeconds: 0 },
    };
  };

  if (typeof dbInstance.runTransaction === "function") {
    return dbInstance.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      const { next, result } = applyWindow(snap.exists ? snap.data() : null);
      if (next) {
        tx.set(docRef, next);
      }
      return result;
    });
  }

  const snap = await docRef.get();
  const { next, result } = applyWindow(snap.exists ? snap.data() : null);
  if (next) {
    await docRef.set(next);
  }
  return result;
}

function buildConfirmationEmailOptions({ recipientEmail, confirmationToken, sender, siteUrl = "https://nfgbrentano.art.br" }) {
  const safeBase = String(siteUrl || "https://nfgbrentano.art.br").replace(/\/+$/, "");
  const confirmUrl = `${safeBase}/confirmar-inscricao?token=${encodeURIComponent(confirmationToken)}`;
  const safeConfirmUrl = escapeHtml(confirmUrl);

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
            <td style="text-align: center; padding-bottom: 32px; border-bottom: 1px solid #1a1a1a;">
              <p style="margin: 0; font-family: sans-serif; font-size: 11px; letter-spacing: 3px; text-transform: uppercase; color: #666666;">Confirme sua inscrição</p>
            </td>
          </tr>
          <tr>
            <td style="text-align: center; padding: 48px 20px 24px;">
              <h1 style="margin: 0 0 20px; font-size: 28px; font-weight: 400; color: #e2e2e2;">Falta apenas um passo</h1>
              <p style="margin: 0 auto; max-width: 480px; font-size: 16px; line-height: 1.7; color: #b5b5b5;">
                Recebemos um pedido para inscrever este e-mail na newsletter de poemas. Clique no botão abaixo para confirmar. Se não foi você, ignore esta mensagem.
              </p>
            </td>
          </tr>
          <tr>
            <td style="text-align: center; padding: 24px 20px 48px;">
              <a href="${safeConfirmUrl}" style="display: inline-block; padding: 14px 32px; font-family: sans-serif; font-size: 13px; letter-spacing: 1px; text-transform: uppercase; color: #050505; background-color: #e2e2e2; text-decoration: none; border-radius: 2px;">Confirmar inscrição</a>
            </td>
          </tr>
          <tr>
            <td style="text-align: center; padding: 32px 20px; border-top: 1px solid #1a1a1a;">
              <p style="margin: 0; font-size: 14px; font-style: italic; color: #666666;">Natanael Fernando Gatti Brentano</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return {
    from: `"${sender.name}" <${sender.address}>`,
    to: recipientEmail,
    subject: "Confirme sua inscrição na newsletter de poemas",
    html,
    text: `Confirme sua inscrição na newsletter de poemas acessando o link abaixo:\n\n${confirmUrl}\n\nSe não foi você quem solicitou, basta ignorar esta mensagem.`,
  };
}

async function handleSubscribeLogic({
  dbInstance,
  email,
  cryptoModule = crypto,
  sendConfirmationEmail = null,
  siteUrl = "https://nfgbrentano.art.br",
}) {
  if (typeof email !== "string") {
    return {
      statusCode: 400,
      body: { success: false, message: "Por favor, insira um e-mail válido." },
    };
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!isValidEmail(normalizedEmail)) {
    return {
      statusCode: 400,
      body: { success: false, message: "Por favor, insira um e-mail válido." },
    };
  }

  const neutralResponse = {
    statusCode: 200,
    body: {
      success: true,
      message: NEUTRAL_SUBSCRIBE_MESSAGE,
      status: "pending_confirmation",
    },
  };

  const docRef = dbInstance.collection("subscribers").doc(normalizedEmail);
  const docSnap = await docRef.get();

  const nowIso = new Date().toISOString();

  if (docSnap.exists) {
    const data = docSnap.data() || {};
    // Já ativo: não envia e-mail nem altera o registro; resposta idêntica evita enumeração (RNF02)
    if (data.active === true) {
      return neutralResponse;
    }

    // Reativação exige nova confirmação (double opt-in — RF03)
    const unsubscribe_token = data.unsubscribe_token || generateToken(cryptoModule);
    const confirmation_token = generateToken(cryptoModule);
    await docRef.update({
      active: false,
      pending_confirmation: true,
      confirmation_token,
      confirmation_requested_at: nowIso,
      unsubscribe_token,
    });

    if (typeof sendConfirmationEmail === "function") {
      await sendConfirmationEmail({
        email: normalizedEmail,
        token: confirmation_token,
        siteUrl,
      });
    }

    return neutralResponse;
  }

  // Novo assinante começa pendente até confirmar o link enviado por e-mail (RF03)
  const unsubscribe_token = generateToken(cryptoModule);
  const confirmation_token = generateToken(cryptoModule);

  await docRef.set({
    email: normalizedEmail,
    active: false,
    pending_confirmation: true,
    confirmation_token,
    confirmation_requested_at: nowIso,
    unsubscribe_token,
    created_at: nowIso,
  });

  if (typeof sendConfirmationEmail === "function") {
    await sendConfirmationEmail({
      email: normalizedEmail,
      token: confirmation_token,
      siteUrl,
    });
  }

  return neutralResponse;
}

async function handleConfirmSubscriptionLogic({ dbInstance, token, cryptoModule = crypto }) {
  if (!token || typeof token !== "string" || !token.trim()) {
    return {
      statusCode: 400,
      body: { success: false, message: "Token de confirmação não fornecido." },
    };
  }

  const cleanToken = token.trim();
  const querySnap = await dbInstance
    .collection("subscribers")
    .where("confirmation_token", "==", cleanToken)
    .limit(1)
    .get();

  if (querySnap.empty) {
    return {
      statusCode: 404,
      body: { success: false, message: "Link de confirmação inválido ou já utilizado." },
    };
  }

  const docSnap = querySnap.docs[0];
  const data = docSnap.data() || {};
  const nowIso = new Date().toISOString();

  if (data.active === true && !data.pending_confirmation) {
    return {
      statusCode: 200,
      body: {
        success: true,
        message: "Inscrição já confirmada anteriormente.",
        already_confirmed: true,
      },
    };
  }

  await docSnap.ref.update({
    active: true,
    pending_confirmation: false,
    confirmation_token: null,
    confirmed_at: nowIso,
    unsubscribe_token: data.unsubscribe_token || generateToken(cryptoModule),
    unsubscribed_at: null,
    deactivated_reason: null,
    deactivated_at: null,
  });

  return {
    statusCode: 200,
    body: {
      success: true,
      message: "Inscrição confirmada com sucesso.",
      already_confirmed: false,
    },
  };
}

async function handleUnsubscribeLogic({ dbInstance, token }) {
  if (!token || typeof token !== "string" || !token.trim()) {
    return {
      statusCode: 400,
      body: { success: false, message: "Token de cancelamento não fornecido." },
    };
  }

  const cleanToken = token.trim();
  const findBy = (field, op) =>
    dbInstance.collection("subscribers").where(field, op, cleanToken).limit(1).get();

  let querySnap = await findBy("unsubscribe_token", "==");
  if (querySnap.empty) {
    // Tokens de cadastros duplicados que foram unificados continuam valendo
    querySnap = await findBy("previous_tokens", "array-contains");
  }

  if (querySnap.empty) {
    return {
      statusCode: 404,
      body: { success: false, message: "Assinatura não encontrada ou link expirado." },
    };
  }

  const docSnap = querySnap.docs[0];
  const data = docSnap.data() || {};
  const nowIso = new Date().toISOString();

  if (data.active === false) {
    return {
      statusCode: 200,
      body: {
        success: true,
        message: "Inscrição já cancelada anteriormente.",
        already_unsubscribed: true,
      },
    };
  }

  await docSnap.ref.update({
    active: false,
    unsubscribed_at: nowIso,
  });

  return {
    statusCode: 200,
    body: {
      success: true,
      message: "Inscrição cancelada com sucesso.",
      already_unsubscribed: false,
    },
  };
}

module.exports = {
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_EMAIL_MAX,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  NEUTRAL_SUBSCRIBE_MESSAGE,
  getClientIp,
  hashRateLimitKey,
  checkRateLimit,
  buildConfirmationEmailOptions,
  escapeHtml,
  normalizeNewsletterPoemContent,
  formatPoemPlainText,
  formatPoemContentHtml,
  isValidEmail,
  handleSubscribeLogic,
  handleConfirmSubscriptionLogic,
  handleUnsubscribeLogic,
};
