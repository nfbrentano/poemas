import { unwrapSafeHTML } from '../utils/html.js';

export function getConfirmSubscriptionEndpoint() {
  if (import.meta.env.VITE_FIREBASE_FUNCTIONS_URL) {
    const base = import.meta.env.VITE_FIREBASE_FUNCTIONS_URL.replace(/\/$/, '');
    return `${base}/confirmSubscription`;
  }
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID || 'poemas-natanael';
  return `https://southamerica-east1-${projectId}.cloudfunctions.net/confirmSubscription`;
}

export default {
  meta: {
    title: 'Confirmar Inscrição',
    robots: 'noindex, nofollow'
  },

  async render(container, _params, { signal } = {}) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      container.innerHTML = unwrapSafeHTML(`
        <div class="unsubscribe-page fade-in" style="max-width: 600px; margin: 6rem auto; text-align: center; padding: 0 2rem;">
          <h2 style="font-size: 24px; font-weight: 400; margin-bottom: 1rem; color: var(--text-color, #e2e2e2);">Você está offline</h2>
          <p style="color: var(--text-muted, #888); margin-bottom: 2rem;">Conecte-se à internet para confirmar sua inscrição.</p>
          <a href="${import.meta.env.BASE_URL}" data-link style="display: inline-block; padding: 12px 24px; border: 1px solid var(--border-color, #333); text-decoration: none; color: var(--text-color, #e2e2e2); text-transform: uppercase; font-size: 11px; letter-spacing: 2px;">Voltar ao site</a>
        </div>
      `);
      return;
    }

    container.innerHTML = unwrapSafeHTML(`
      <div class="unsubscribe-page fade-in" style="max-width: 600px; margin: 6rem auto; text-align: center; padding: 0 2rem;">
        <h2 style="font-size: 24px; font-weight: 400; margin-bottom: 1rem; color: var(--text-color, #e2e2e2);">Confirmando inscrição...</h2>
        <p style="color: var(--text-muted, #888);">Aguarde um instante.</p>
      </div>
    `);

    const urlParams = new URLSearchParams(window.location.search);
    const token = urlParams.get('token');

    if (!token || !token.trim()) {
      container.innerHTML = unwrapSafeHTML(`
        <div class="unsubscribe-page fade-in" style="max-width: 600px; margin: 6rem auto; text-align: center; padding: 0 2rem;">
          <h2 style="font-size: 24px; font-weight: 400; margin-bottom: 1rem; color: var(--text-color, #e2e2e2);">Link inválido</h2>
          <p style="color: var(--text-muted, #888); margin-bottom: 2rem;">Não encontramos o token de confirmação na URL.</p>
          <a href="${import.meta.env.BASE_URL}" data-link style="display: inline-block; padding: 12px 24px; border: 1px solid var(--border-color, #333); text-decoration: none; color: var(--text-color, #e2e2e2); text-transform: uppercase; font-size: 11px; letter-spacing: 2px;">Voltar ao site</a>
        </div>
      `);
      return;
    }

    try {
      const endpoint = getConfirmSubscriptionEndpoint();
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token.trim() })
      });
      // A requisição segue até o fim; só a tela deixa de ser atualizada se o leitor saiu
      if (signal?.aborted) return;

      if (res.status === 404) {
        container.innerHTML = unwrapSafeHTML(`
          <div class="unsubscribe-page fade-in" style="max-width: 600px; margin: 6rem auto; text-align: center; padding: 0 2rem;">
            <h2 style="font-size: 24px; font-weight: 400; margin-bottom: 1rem; color: var(--text-color, #e2e2e2);">Link inválido ou já utilizado</h2>
            <p style="color: var(--text-muted, #888); margin-bottom: 2rem;">Não encontramos uma inscrição pendente para este link. Se precisar, solicite uma nova inscrição no site.</p>
            <a href="${import.meta.env.BASE_URL}" data-link style="display: inline-block; padding: 12px 24px; border: 1px solid var(--border-color, #333); text-decoration: none; color: var(--text-color, #e2e2e2); text-transform: uppercase; font-size: 11px; letter-spacing: 2px;">Voltar ao site</a>
          </div>
        `);
        return;
      }

      if (!res.ok) throw new Error('Falha ao confirmar inscrição');

      container.innerHTML = unwrapSafeHTML(`
        <div class="unsubscribe-page fade-in" style="max-width: 600px; margin: 6rem auto; text-align: center; padding: 0 2rem;">
          <h2 style="font-size: 24px; font-weight: 400; margin-bottom: 1rem; color: var(--text-color, #e2e2e2);">Inscrição confirmada</h2>
          <p style="color: var(--text-muted, #888); margin-bottom: 3rem; line-height: 1.6; font-size: 16px;">
            Obrigado por confirmar! A partir de agora você receberá os novos poemas diretamente no seu e-mail.
          </p>
          <a href="${import.meta.env.BASE_URL}" data-link style="display: inline-block; padding: 12px 24px; border: 1px solid var(--border-color, #333); text-decoration: none; color: var(--text-color, #e2e2e2); text-transform: uppercase; font-size: 11px; letter-spacing: 2px; transition: background-color 0.2s;">Voltar para o início</a>
        </div>
      `);
    } catch (e) {
      if (signal?.aborted) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        container.innerHTML = unwrapSafeHTML(`
          <div class="unsubscribe-page fade-in" style="max-width: 600px; margin: 6rem auto; text-align: center; padding: 0 2rem;">
            <h2 style="font-size: 24px; font-weight: 400; margin-bottom: 1rem; color: var(--text-color, #e2e2e2);">Você está offline</h2>
            <p style="color: var(--text-muted, #888); margin-bottom: 3rem;">Conecte-se à internet para confirmar sua inscrição.</p>
            <a href="${import.meta.env.BASE_URL}" data-link style="display: inline-block; padding: 12px 24px; border: 1px solid var(--border-color, #333); text-decoration: none; color: var(--text-color, #e2e2e2); text-transform: uppercase; font-size: 11px; letter-spacing: 2px;">Voltar ao site</a>
          </div>
        `);
        return;
      }

      console.error(e);
      container.innerHTML = unwrapSafeHTML(`
        <div class="unsubscribe-page fade-in" style="max-width: 600px; margin: 6rem auto; text-align: center; padding: 0 2rem;">
          <h2 style="font-size: 24px; font-weight: 400; margin-bottom: 1rem; color: var(--text-color, #e2e2e2);">Ocorreu um erro</h2>
          <p style="color: var(--text-muted, #888); margin-bottom: 3rem;">Não foi possível confirmar sua inscrição. Tente novamente mais tarde.</p>
          <a href="${import.meta.env.BASE_URL}" data-link style="display: inline-block; padding: 12px 24px; border: 1px solid var(--border-color, #333); text-decoration: none; color: var(--text-color, #e2e2e2); text-transform: uppercase; font-size: 11px; letter-spacing: 2px;">Voltar ao site</a>
        </div>
      `);
    }
  }
};
