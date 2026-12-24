// Cloudflare Turnstile (captcha). O script só é baixado quando o leitor começa a usar o formulário.

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const TOKEN_TIMEOUT_MS = 30000;

let scriptPromise = null;

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = SCRIPT_URL;
      script.async = true;
      script.onload = () => resolve(window.turnstile);
      script.onerror = () => {
        scriptPromise = null;
        script.remove();
        reject(new Error('Não foi possível carregar o captcha.'));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

export function createTurnstile(container, siteKey) {
  let token = null;
  let widget = null;
  let waiters = [];

  const settle = (value, error) => {
    token = value;
    waiters.forEach(({ resolve, reject }) => (error ? reject(error) : resolve(value)));
    waiters = [];
  };

  const mount = () => {
    if (!widget) {
      widget = loadTurnstile().then((api) => ({
        api,
        id: api.render(container, {
          sitekey: siteKey,
          action: 'newsletter',
          // Só aparece se a Cloudflare pedir interação do leitor
          appearance: 'interaction-only',
          callback: (value) => settle(value),
          'expired-callback': () => { token = null; },
          'error-callback': () => { settle(null, new Error('Falha no captcha.')); }
        })
      }));
      widget.catch(() => { widget = null; });
    }
    return widget;
  };

  return {
    mount,
    async getToken() {
      await mount();
      if (token) return token;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('O captcha demorou demais.')), TOKEN_TIMEOUT_MS);
        waiters.push({
          resolve: (value) => { clearTimeout(timer); resolve(value); },
          reject: (error) => { clearTimeout(timer); reject(error); }
        });
      });
    },
    /** Cada token vale uma única vez. */
    async reset() {
      token = null;
      if (!widget) return;
      const { api, id } = await widget;
      api.reset(id);
    }
  };
}
