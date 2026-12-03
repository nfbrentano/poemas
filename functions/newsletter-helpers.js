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

async function handleSubscribeLogic({ dbInstance, email, cryptoModule = crypto }) {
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
  const docRef = dbInstance.collection("subscribers").doc(normalizedEmail);
  const docSnap = await docRef.get();

  const nowIso = new Date().toISOString();

  if (docSnap.exists) {
    const data = docSnap.data() || {};
    if (data.active === true) {
      return {
        statusCode: 200,
        body: {
          success: true,
          message: "Obrigado por assinar.",
          status: "subscribed",
        },
      };
    }

    // Reativação de assinante anteriormente inativado (resposta neutra evita enumeração)
    const unsubscribe_token = data.unsubscribe_token || (typeof cryptoModule.randomUUID === "function" ? cryptoModule.randomUUID() : cryptoModule.randomBytes(16).toString("hex"));
    await docRef.update({
      active: true,
      unsubscribe_token,
      reactivated_at: nowIso,
      unsubscribed_at: null,
    });

    return {
      statusCode: 200,
      body: {
        success: true,
        message: "Obrigado por assinar.",
        status: "subscribed",
      },
    };
  }

  // Novo assinante
  const unsubscribe_token = typeof cryptoModule.randomUUID === "function"
    ? cryptoModule.randomUUID()
    : cryptoModule.randomBytes(16).toString("hex");

  await docRef.set({
    email: normalizedEmail,
    active: true,
    unsubscribe_token,
    created_at: nowIso,
  });

  return {
    statusCode: 200,
    body: {
      success: true,
      message: "Obrigado por assinar.",
      status: "subscribed",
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
  const querySnap = await dbInstance
    .collection("subscribers")
    .where("unsubscribe_token", "==", cleanToken)
    .limit(1)
    .get();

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
  escapeHtml,
  normalizeNewsletterPoemContent,
  formatPoemPlainText,
  formatPoemContentHtml,
  isValidEmail,
  handleSubscribeLogic,
  handleUnsubscribeLogic,
};
