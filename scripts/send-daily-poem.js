import { fileURLToPath } from 'url';
import { initializeApp, getApps } from 'firebase/app';
import { getFirestore, collection, getDocs, query, where, addDoc, setDoc, doc, getDoc } from 'firebase/firestore';
import nodemailer from 'nodemailer';
import { getPoemOfDay } from '../src/utils/poemOfDay.js';
import { reportError } from '../src/utils/error-reporter.js';
import { normalizePoemContent } from '../src/utils/text-format.js';
import { getFirebaseConfig, installFirebaseNodeReferer } from './build-data-cache.js';

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function formatPoemContentHtml(content) {
  const normalized = normalizePoemContent(content || '');
  let safeContent = escapeHtml(normalized);
  let prev;
  do {
    prev = safeContent;
    safeContent = safeContent.replace(
      /&lt;(strong|em)&gt;([\s\S]*?)&lt;\/\1&gt;/g,
      '<$1>$2</$1>'
    );
  } while (safeContent !== prev);

  return safeContent
    .replace(/\r\n/g, '\n')
    .replace(/\n\n+/g, '</p><p style="margin: 1.5em 0; font-size: 18px; line-height: 2; color: #e2e2e2;">')
    .replace(/\n/g, '<br>');
}

export function buildDailyPoemEmailHtml({ poem, baseUrl = 'https://nfgbrentano.art.br/' }) {
  const safeTitle = escapeHtml(poem?.title || '');
  const poemContentHtml = formatPoemContentHtml(poem?.content || '');
  const safeBaseUrl = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const poemUrl = `${safeBaseUrl}poema/${encodeURIComponent(poem?.slug || '')}`;

  return `<!DOCTYPE html>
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
              <p style="margin: 0; font-family: sans-serif; font-size: 11px; letter-spacing: 3px; text-transform: uppercase; color: #666666;">Poema do Dia</p>
            </td>
          </tr>
          <tr>
            <td style="text-align: center; padding: 60px 20px 20px;">
              <h1 style="margin: 0; font-size: 36px; font-weight: 400; color: #e2e2e2; line-height: 1.2;">${safeTitle}</h1>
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
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function getDailyPoemRecipients() {
  const envRecipients = process.env.DAILY_POEM_RECIPIENTS;
  if (!envRecipients || !envRecipients.trim()) {
    return ['nfgbrentano@gmail.com'];
  }
  return envRecipients
    .split(',')
    .map(e => e.trim())
    .filter(Boolean);
}

const baseUrl = 'https://nfgbrentano.art.br/';

/**
 * Retorna a data atual no fuso BRT (America/Sao_Paulo) no formato YYYY-MM-DD.
 * Usada como chave de deduplicação de envio diário (RF04/CA04).
 * @returns {string}
 */
export function getTodayBRT() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

/**
 * Verifica no Firestore se o e-mail diário já foi enviado hoje (BRT).
 * @param {import('firebase/firestore').Firestore} db
 * @returns {Promise<boolean>}
 */
async function alreadySentToday(db) {
  try {
    const today = getTodayBRT();
    const ref = doc(db, 'daily_poem_log', today);
    const snap = await getDoc(ref);
    return snap.exists();
  } catch {
    // Em caso de falha na leitura, deixar o envio prosseguir (melhor duplicar do que pular).
    return false;
  }
}

/**
 * Registra no Firestore que o e-mail diário foi enviado hoje (BRT).
 * @param {import('firebase/firestore').Firestore} db
 * @param {string} poemTitle
 * @param {string} messageId
 */
async function markSentToday(db, poemTitle, messageId) {
  try {
    const today = getTodayBRT();
    const ref = doc(db, 'daily_poem_log', today);
    await setDoc(ref, {
      sent_date: today,
      poem_title: poemTitle,
      message_id: messageId,
      sent_at: new Date().toISOString()
    });
  } catch {
    // Falha silenciosa no log — o e-mail já foi enviado com sucesso.
  }
}

export async function sendDailyPoem({ dbInstance, transporterInstance, log = console.log, errorLog = console.error } = {}) {
  const firebaseConfig = getFirebaseConfig();
  const gmailUser = process.env.GMAIL_USER;
  const gmailPass = process.env.GMAIL_PASS;

  let db = dbInstance;
  let transporter = transporterInstance;

  if (!db) {
    if (!firebaseConfig.apiKey || !gmailUser || !gmailPass) {
      errorLog('Firebase credentials and Gmail credentials (GMAIL_USER, GMAIL_PASS) are required.');
      process.exit(1);
    }
    installFirebaseNodeReferer();
    const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
    db = getFirestore(app);
  }

  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: gmailUser,
        pass: gmailPass
      }
    });
  }

  try {
    log('Fetching published poems...');
    
    const q = query(
      collection(db, 'poems'),
      where('status', '==', 'published')
    );
    const snapshot = await getDocs(q);
    const poems = snapshot.docs.map(doc => doc.data());
      
    if (poems.length === 0) {
      log('No published poems found.');
      return { success: true, count: 0 };
    }
    
    // RF04/CA04: não enviar se já foi enviado hoje em BRT.
    const sent = await alreadySentToday(db);
    if (sent) {
      log(`[daily-poem] E-mail já enviado hoje (${getTodayBRT()} BRT). Pulando envio duplicado.`);
      return { success: true, count: 0, skipped: true };
    }

    // Pick a random poem
    const randomPoem = getPoemOfDay(poems);
    const recipients = getDailyPoemRecipients();
    
    log(`Sending poem: "${randomPoem.title}" to ${recipients.join(', ')} via Gmail SMTP...`);
    
    const htmlContent = buildDailyPoemEmailHtml({ poem: randomPoem, baseUrl });

    const info = await transporter.sendMail({
      from: `"Poemas" <${gmailUser}>`, 
      to: recipients.join(', '),
      subject: `Poema do Dia: ${randomPoem.title}`,
      html: htmlContent,
      headers: {
        // Sem One-Click: o envio diário vai para uma lista fixa (DAILY_POEM_RECIPIENTS), sem token
        'List-Unsubscribe': `<mailto:${gmailUser}?subject=Unsubscribe%20daily-author>`
      }
    });
    
    // Nodemailer 11 não corrige endereço malformado: ele volta em `rejected` e os demais recebem.
    const rejected = info.rejected || [];
    if (rejected.length) {
      errorLog(`[daily-poem] ${rejected.length} destinatário(s) recusado(s); confira DAILY_POEM_RECIPIENTS.`);
    }
    log('Email sent successfully. Response:', info.messageId);
    // RF04/CA04: registrar no Firestore para evitar reenvio no mesmo dia BRT.
    await markSentToday(db, randomPoem.title, info.messageId);
    return { success: true, count: recipients.length - rejected.length, messageId: info.messageId };
  } catch (err) {
    errorLog('Failed to send daily poem:', err);
    await reportError(err, {
      source: 'backend:scripts',
      category: 'smtp',
      severity: 'critical',
      route_or_task: 'scripts/send-daily-poem.js',
      user_agent: 'node-script/send-daily-poem',
      context: { script: 'send-daily-poem' },
      dbInstance: db,
      addDocFn: addDoc,
      collectionFn: collection,
      skipSessionLimits: true
    });
    throw err;
  }
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  sendDailyPoem()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
