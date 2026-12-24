/** Resume em uma frase o retorno da Cloud Function `sendNewsletter`. */
export function describeNewsletterResult(data) {
  const parts = [`${data?.successCount ?? data?.count ?? 0} enviado(s)`];
  if (data?.failCount) parts.push(`${data.failCount} falha(s)`);
  if (data?.skippedCount) parts.push(`${data.skippedCount} já havia(m) recebido`);
  if (data?.pendingCount) parts.push(`${data.pendingCount} sem confirmação de entrega (não reenviado)`);
  return parts.join(', ');
}
