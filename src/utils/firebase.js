import { initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, getToken } from 'firebase/app-check';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID
};

export const app = initializeApp(firebaseConfig);

// App Check fica desligado enquanto não houver chave reCAPTCHA Enterprise no build.
// Precisa iniciar antes do primeiro uso do Firestore.
const appCheckSiteKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
const appCheck = appCheckSiteKey && typeof document !== 'undefined'
  ? initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey),
      isTokenAutoRefreshEnabled: true
    })
  : null;

/** Cabeçalho para as functions chamadas por `fetch`; vazio se o App Check não estiver ativo. */
export const getAppCheckHeaders = async () => {
  if (!appCheck) return {};
  try {
    const { token } = await getToken(appCheck);
    return { 'X-Firebase-AppCheck': token };
  } catch {
    return {};
  }
};

export const db = getFirestore(app);

let authInstance = null;
export const getFirebaseAuth = async () => {
  if (!authInstance) {
    const { getAuth } = await import('firebase/auth');
    authInstance = getAuth(app);
  }
  return authInstance;
};

let storageInstance = null;
export const getFirebaseStorage = async () => {
  if (!storageInstance) {
    const { getStorage } = await import('firebase/storage');
    storageInstance = getStorage(app);
  }
  return storageInstance;
};

let functionsInstance = null;
export const getFirebaseFunctions = async () => {
  if (!functionsInstance) {
    const { getFunctions } = await import('firebase/functions');
    functionsInstance = getFunctions(app, 'southamerica-east1'); // Standard region for Brazil, update if needed
  }
  return functionsInstance;
};
