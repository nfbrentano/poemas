/** Resume em uma frase o retorno da Cloud Function `sendNewsletter`. */
export function describeNewsletterResult(data) {
  const parts = [`${data?.successCount ?? data?.count ?? 0} enviado(s)`];
  if (data?.failCount) parts.push(`${data.failCount} falha(s)`);
  if (data?.skippedCount) parts.push(`${data.skippedCount} já havia(m) recebido`);
  if (data?.pendingCount) parts.push(`${data.pendingCount} sem confirmação de entrega (não reenviado)`);
  return parts.join(', ');
}

/** A flag de pendência só sai quando ninguém ficou para trás (o reenvio pula quem já recebeu). */
export function isNewsletterDelivered(data) {
  return !data?.failCount;
}

/** Push sem nenhuma entrega e com falhas continua pendente; assinaturas expiradas não contam. */
export function isPushDelivered(data) {
  return !(!data?.sent && (data?.failed || 0) - (data?.removed || 0) > 0);
}
