const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const { initializeApp, getApps } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const nodemailer = require("nodemailer");
const webPush = require("web-push");
const { buildFunctionErrorPayload, logBackendFunctionError } = require("./error-logger");
const { assertAdminAuth, buildPushPayload, sendPushForPoem, handleSendPushLogic } = require("./push-helpers");
const { runScheduledPublish, dispatchDeployWorkflow } = require("./scheduled-publish");
const { passesAppCheck } = require("./app-check");
const { passesTurnstile } = require("./turnstile");

if (getApps().length === 0) {
  initializeApp();
}
const db = getFirestore();

// Define os secrets necessários para a função
const gmailUser = defineSecret("GMAIL_USER");
const gmailAppPassword = defineSecret("GMAIL_APP_PASSWORD");
const senderName = defineSecret("SENDER_NAME");
const vapidPublicKey = defineSecret("VAPID_PUBLIC_KEY");
const vapidPrivateKey = defineSecret("VAPID_PRIVATE_KEY");
const vapidSubject = defineSecret("VAPID_SUBJECT");
const githubDispatchToken = defineSecret("GH_DISPATCH_TOKEN");
const turnstileSecretKey = defineSecret("TURNSTILE_SECRET_KEY");

const siteUrl = "https://nfgbrentano.art.br";

const {
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_EMAIL_MAX,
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
} = require("./newsletter-helpers");
const {
  buildUnsubscribeApiUrl,
  buildMailOptions,
  sendCampaign,
  fetchActiveSubscribers,
  sendPoemNewsletter,
} = require("./newsletter-send");

exports.escapeHtml = escapeHtml;
exports.normalizeNewsletterPoemContent = normalizeNewsletterPoemContent;
exports.formatPoemPlainText = formatPoemPlainText;
exports.formatPoemContentHtml = formatPoemContentHtml;
exports.isValidEmail = isValidEmail;
exports.checkRateLimit = checkRateLimit;
exports.buildConfirmationEmailOptions = buildConfirmationEmailOptions;
exports.handleSubscribeLogic = handleSubscribeLogic;
exports.handleConfirmSubscriptionLogic = handleConfirmSubscriptionLogic;
exports.handleUnsubscribeLogic = handleUnsubscribeLogic;
exports.buildFunctionErrorPayload = buildFunctionErrorPayload;
exports.buildPushPayload = buildPushPayload;
exports.handleSendPushLogic = handleSendPushLogic;
exports.logBackendFunctionError = (dbInstance, error, options = {}) =>
  logBackendFunctionError(dbInstance || db, error, { logger, ...options });

function createCampaignTransporter(user, pass) {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    pool: true,
    maxConnections: 5,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
    auth: { user, pass },
  });
}

exports.subscribeNewsletter = onRequest(
  {
    region: "southamerica-east1",
    cors: true,
    maxInstances: 5,
    secrets: [gmailUser, gmailAppPassword, senderName, turnstileSecretKey],
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ success: false, message: "Método não permitido. Use POST." });
      return;
    }

    if (!(await passesAppCheck(req))) {
      res.status(401).json({ success: false, message: "Não foi possível validar o acesso. Recarregue a página." });
      return;
    }

    try {
      const ipHash = hashRateLimitKey(getClientIp(req));
      const ipLimit = await checkRateLimit({
        dbInstance: db,
        key: `subscribe_ip_${ipHash}`,
        maxRequests: DEFAULT_RATE_LIMIT_MAX,
      });
      if (!ipLimit.allowed) {
        res.set("Retry-After", String(ipLimit.retryAfterSeconds));
        res.status(429).json({
          success: false,
          message: "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
        });
        return;
      }

      // Depois do limite por IP (barra repetição) e antes de gastar o limite do e-mail de alguém
      const human = await passesTurnstile(req.body?.captcha_token, {
        secret: turnstileSecretKey.value(),
        ip: getClientIp(req),
      });
      if (!human) {
        res.status(403).json({ success: false, message: "Não foi possível confirmar o captcha. Tente novamente." });
        return;
      }

      const email = req.body?.email;
      const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
      if (isValidEmail(normalizedEmail)) {
        const emailHash = hashRateLimitKey(normalizedEmail);
        const emailLimit = await checkRateLimit({
          dbInstance: db,
          key: `subscribe_email_${emailHash}`,
          maxRequests: DEFAULT_RATE_LIMIT_EMAIL_MAX,
        });
        if (!emailLimit.allowed) {
          res.set("Retry-After", String(emailLimit.retryAfterSeconds));
          res.status(429).json({
            success: false,
            message: "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
          });
          return;
        }
      }

      const GMAIL_USER = gmailUser.value();
      const GMAIL_APP_PASSWORD = gmailAppPassword.value();
      const SENDER_NAME = senderName.value() || "Natanael Fernando Gatti Brentano";

      const sendConfirmationEmail = async ({ email: recipientEmail, token }) => {
        const transporter = nodemailer.createTransport({
          host: "smtp.gmail.com",
          port: 465,
          secure: true,
          connectionTimeout: 5000,
          greetingTimeout: 5000,
          socketTimeout: 10000,
          auth: {
            user: GMAIL_USER,
            pass: GMAIL_APP_PASSWORD,
          },
        });
        try {
          await transporter.sendMail(
            buildConfirmationEmailOptions({
              recipientEmail,
              confirmationToken: token,
              sender: { name: SENDER_NAME, address: GMAIL_USER },
              siteUrl,
            })
          );
        } finally {
          transporter.close();
        }
      };

      const result = await handleSubscribeLogic({
        dbInstance: db,
        email,
        sendConfirmationEmail,
        siteUrl,
      });
      res.status(result.statusCode).json(result.body);
    } catch (error) {
      logger.error("Erro na função subscribeNewsletter:", error);
      await logBackendFunctionError(db, error, {
        category: "runtime",
        severity: "error",
        route_or_task: "subscribeNewsletter",
      });
      res.status(500).json({ success: false, message: "Erro ao processar inscrição." });
    }
  }
);

exports.confirmSubscription = onRequest(
  {
    region: "southamerica-east1",
    // Chamada pelo link de confirmação, sem login. Declarado para o deploy reaplicar o acesso.
    invoker: "public",
    cors: true,
    maxInstances: 5,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ success: false, message: "Método não permitido. Use POST." });
      return;
    }

    try {
      const token = req.body?.token || req.query?.token;
      const result = await handleConfirmSubscriptionLogic({ dbInstance: db, token });
      res.status(result.statusCode).json(result.body);
    } catch (error) {
      logger.error("Erro na função confirmSubscription:", error);
      await logBackendFunctionError(db, error, {
        category: "runtime",
        severity: "error",
        route_or_task: "confirmSubscription",
      });
      res.status(500).json({ success: false, message: "Erro ao confirmar inscrição." });
    }
  }
);

exports.unsubscribeNewsletter = onRequest(
  {
    region: "southamerica-east1",
    cors: true,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ success: false, message: "Método não permitido. Use POST." });
      return;
    }

    try {
      // O descadastro em um clique (RFC 8058) faz POST com o token na URL do cabeçalho
      const token = req.body?.token || req.query?.token;
      const result = await handleUnsubscribeLogic({ dbInstance: db, token });
      res.status(result.statusCode).json(result.body);
    } catch (error) {
      logger.error("Erro na função unsubscribeNewsletter:", error);
      await logBackendFunctionError(db, error, {
        category: "runtime",
        severity: "error",
        route_or_task: "unsubscribeNewsletter",
      });
      res.status(500).json({ success: false, message: "Erro ao processar cancelamento." });
    }
  }
);

exports.sendNewsletter = onCall(
  {
    region: "southamerica-east1",
    secrets: [gmailUser, gmailAppPassword, senderName],
    timeoutSeconds: 540,
  },
  async (request) => {
    // 1. Validar autenticação e perfil administrador (RF01, RNF02, CA01)
    assertAdminAuth(
      request.auth,
      (code, message) => new HttpsError(code, message),
      "enviar a newsletter"
    );

    const { poemId, targetEmail } = request.data || {};
    if (!poemId || typeof poemId !== "string") {
      throw new HttpsError("invalid-argument", "O parâmetro poemId é obrigatório.");
    }
    if (targetEmail !== undefined && targetEmail !== null && targetEmail !== "" && !isValidEmail(String(targetEmail).trim())) {
      throw new HttpsError("invalid-argument", "O parâmetro targetEmail deve ser um e-mail válido.");
    }

    const GMAIL_USER = gmailUser.value();
    const GMAIL_APP_PASSWORD = gmailAppPassword.value();
    const SENDER_NAME = senderName.value() || "Natanael Fernando Gatti Brentano";

    try {
      // 2. Buscar Poema
      const poemDoc = await db.collection("poems").doc(poemId).get();
      if (!poemDoc.exists) {
        throw new HttpsError("not-found", "Poema não encontrado.");
      }
      const poem = poemDoc.data();

      // 3. Buscar Assinantes
      const subscribers = [];
      if (targetEmail) {
        // Envio individual usa o token real do assinante, se ele existir
        const typedEmail = String(targetEmail).trim();
        let found = null;
        for (const email of new Set([typedEmail.toLowerCase(), typedEmail])) {
          const match = await db
            .collection("subscribers")
            .where("email", "==", email)
            .limit(1)
            .get();
          if (!match.empty) {
            found = match.docs[0];
            break;
          }
        }
        subscribers.push({
          email: typedEmail,
          unsubscribe_token: found?.data().unsubscribe_token || null,
          ref: found?.ref || null,
        });
      } else {
        subscribers.push(...(await fetchActiveSubscribers(db)));
      }

      if (subscribers.length === 0) {
        return {
          success: true,
          message: "Nenhum assinante ativo encontrado.",
          count: 0,
        };
      }

      const transporter = createCampaignTransporter(GMAIL_USER, GMAIL_APP_PASSWORD);

      const unsubscribeApiUrl = buildUnsubscribeApiUrl(process.env.GCLOUD_PROJECT);
      let result;
      try {
        result = await sendCampaign({
          recipients: subscribers,
          transporter,
          logger,
          // Envios individuais (testes) não entram no registro da campanha
          campaignRef: targetEmail ? null : db.collection("newsletter_campaigns").doc(poemId),
          buildMail: (recipient) =>
            buildMailOptions({
              poem,
              recipient,
              sender: { name: SENDER_NAME, address: GMAIL_USER },
              siteUrl,
              unsubscribeApiUrl,
            }),
        });
      } finally {
        transporter.close();
      }

      const { successCount, failCount, skippedCount, pendingCount } = result;
      const counts = `Sucesso: ${successCount}, Falhas: ${failCount}, Já recebido: ${skippedCount}, Sem confirmação: ${pendingCount}.`;

      if (result.abortError) {
        logger.error("Envio de newsletter abortado:", result.abortError);
        throw new HttpsError(
          "failed-precondition",
          `Envio abortado por falha de autenticação ou cota no SMTP. Nenhum assinante foi desativado por isso. ${counts} Reenvie depois de resolver.`
        );
      }

      if (successCount === 0 && failCount > 0) {
        throw new Error(`Todos os envios falharam via Gmail SMTP. ${result.firstError?.message || ""}`);
      }

      if (failCount > 0) {
        await logBackendFunctionError(
          db,
          new Error(`Falha parcial no envio de newsletter (${failCount} falha(s) de ${subscribers.length})`),
          {
            category: "smtp",
            severity: "warning",
            route_or_task: "sendNewsletter",
            context: { poemId, successCount, failCount, total: subscribers.length },
          }
        );
      }

      // Log success
      await db.collection("email_campaign_logs").add({
        poem_id: poemId,
        channel: "newsletter",
        status: successCount > 0 || failCount === 0 ? "success" : "failed",
        type: targetEmail ? "individual" : "newsletter",
        target_email: targetEmail || null,
        success_count: successCount,
        fail_count: failCount,
        details: targetEmail
          ? `Envio individual para ${targetEmail}. ${counts}`
          : `Newsletter enviada via Gmail SMTP. ${counts}`,
        created_at: FieldValue.serverTimestamp(),
      });

      return {
        success: true,
        count: successCount,
        successCount,
        failCount,
        skippedCount,
        pendingCount,
      };
    } catch (error) {
      logger.error("Erro na função sendnewsletter:", error);

      await logBackendFunctionError(db, error, {
        category: String(error?.message || "").includes("SMTP") ? "smtp" : "runtime",
        severity: "critical",
        route_or_task: "sendNewsletter",
        context: {
          poemId,
          type: targetEmail ? "individual" : "newsletter",
        },
      });

      // Tentativa de log
      await db
        .collection("email_campaign_logs")
        .add({
          poem_id: poemId,
          channel: "newsletter",
          status: "failed",
          type: targetEmail ? "individual" : "newsletter",
          target_email: targetEmail || null,
          details: `Erro geral na execução: ${error.message || String(error)}`,
          created_at: FieldValue.serverTimestamp(),
        })
        .catch(() => {});

      if (error instanceof HttpsError) throw error;
      throw new HttpsError("internal", "Falha ao enviar newsletter.");
    }
  }
);

exports.sendPushNotification = onCall(
  {
    region: "southamerica-east1",
    secrets: [vapidPublicKey, vapidPrivateKey, vapidSubject],
  },
  async (request) => {
    try {
      return await handleSendPushLogic({
        auth: request.auth,
        data: request.data || {},
        dbInstance: db,
        webPush,
        vapidPublicKey: vapidPublicKey.value(),
        vapidPrivateKey: vapidPrivateKey.value(),
        vapidSubject: vapidSubject.value() || "mailto:nfgbrentano@gmail.com",
        siteUrl,
        logger,
        logErrorFn: logBackendFunctionError,
        createError: (code, message) => new HttpsError(code, message),
        createdAtValue: FieldValue.serverTimestamp(),
      });
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error;
      }
      logger.error("Erro na função sendPushNotification:", error);
      await logBackendFunctionError(db, error, {
        category: "runtime",
        severity: "critical",
        route_or_task: "sendPushNotification",
        context: { poemId: request.data?.poemId || null },
      });
      throw new HttpsError("internal", "Falha ao enviar notificações push.");
    }
  }
);

// Publica os poemas agendados vencidos, pede o rebuild do site e envia as notificações marcadas.
exports.publishScheduledPoems = onSchedule(
  {
    schedule: "0 * * * *",
    timeZone: "America/Sao_Paulo",
    region: "southamerica-east1",
    timeoutSeconds: 540,
    maxInstances: 1,
    concurrency: 1,
    secrets: [
      gmailUser,
      gmailAppPassword,
      senderName,
      vapidPublicKey,
      vapidPrivateKey,
      vapidSubject,
      githubDispatchToken,
    ],
  },
  async () => {
    const result = await runScheduledPublish({
      db,
      logger,
      dispatchDeploy: () => dispatchDeployWorkflow({ token: githubDispatchToken.value() }),
      sendNewsletter: (poemId) =>
        sendPoemNewsletter({
          dbInstance: db,
          poemId,
          sender: {
            name: senderName.value() || "Natanael Fernando Gatti Brentano",
            address: gmailUser.value(),
          },
          siteUrl,
          unsubscribeApiUrl: buildUnsubscribeApiUrl(process.env.GCLOUD_PROJECT),
          createTransporter: () => createCampaignTransporter(gmailUser.value(), gmailAppPassword.value()),
          logger,
          createdAtValue: FieldValue.serverTimestamp(),
        }),
      sendPush: (poemId) =>
        sendPushForPoem({
          data: { poemId },
          dbInstance: db,
          webPush,
          vapidPublicKey: vapidPublicKey.value(),
          vapidPrivateKey: vapidPrivateKey.value(),
          vapidSubject: vapidSubject.value() || "mailto:nfgbrentano@gmail.com",
          siteUrl,
          logger,
          logErrorFn: logBackendFunctionError,
          createdAtValue: FieldValue.serverTimestamp(),
        }),
    });

    logger.info("publishScheduledPoems:", result);
    // Lançar marca a execução como falha no Cloud Scheduler; o que faltou é retomado na próxima
    if (result.errors.length > 0) {
      throw new Error(`Publicação agendada com ${result.errors.length} falha(s). Veja error_logs.`);
    }
  }
);
