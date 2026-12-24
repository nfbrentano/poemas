// Validação do Cloudflare Turnstile. Sem a chave secreta, a verificação fica desligada.

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

async function passesTurnstile(token, { secret, ip, fetchImpl = fetch } = {}) {
  if (!secret) return true;
  if (typeof token !== "string" || !token || token.length > 2048) return false;

  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set("remoteip", ip);
  try {
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    const result = await response.json();
    return result.success === true;
  } catch {
    // Sem resposta da Cloudflare não dá para confirmar: recusa e o leitor tenta de novo
    return false;
  }
}

module.exports = { passesTurnstile };
