// Publicador aposentado: os poemas agendados são publicados pela Cloud Function
// `publishScheduledPoems` (functions/scheduled-publish.js), de hora em hora.
// Este arquivo só existe para `npm run publish:scheduled` não apontar para o nada.

console.log('A publicação de agendados agora é feita pela Cloud Function "publishScheduledPoems", de hora em hora.');
console.log('Para rodar fora do horário: Google Cloud Console > Cloud Scheduler > "Forçar execução" no job dessa função.');
