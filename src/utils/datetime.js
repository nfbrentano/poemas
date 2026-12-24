// Datas do painel: gravadas em ISO (UTC) e sempre exibidas/digitadas no horário de Brasília.

export const SITE_TIME_ZONE = 'America/Sao_Paulo';

const zonedFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SITE_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

function zonedParts(timestamp) {
  const parts = {};
  zonedFormatter.formatToParts(new Date(timestamp)).forEach(p => { parts[p.type] = p.value; });
  return parts;
}

/** Diferença (ms) entre o relógio de parede em Brasília e o UTC no instante informado. */
function zoneOffset(timestamp) {
  const p = zonedParts(timestamp);
  const wallClock = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return wallClock - Math.floor(timestamp / 60000) * 60000;
}

/**
 * ISO → valor de um `<input type="datetime-local">` (AAAA-MM-DDTHH:mm, horário de Brasília).
 *
 * @param {string|null|undefined} iso
 * @returns {string} Vazio quando a data é ausente ou inválida
 */
export function isoToLocalInput(iso) {
  if (!iso) return '';
  const timestamp = new Date(iso).getTime();
  if (Number.isNaN(timestamp)) return '';
  const p = zonedParts(timestamp);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * Valor de um `<input type="datetime-local">` (horário de Brasília) → ISO em UTC.
 *
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function localInputToIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value || ''));
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  // Segunda passada cobre datas em torno de mudanças de fuso (horário de verão histórico)
  const firstGuess = wallClock - zoneOffset(wallClock);
  return new Date(wallClock - zoneOffset(firstGuess)).toISOString();
}

function format(iso, method, options) {
  const date = new Date(iso || '');
  if (Number.isNaN(date.getTime())) return '—';
  return date[method]('pt-BR', { timeZone: SITE_TIME_ZONE, ...options });
}

export function formatSiteDate(iso, options) {
  return format(iso, 'toLocaleDateString', options);
}

export function formatSiteDateTime(iso, options = { dateStyle: 'short', timeStyle: 'short' }) {
  return format(iso, 'toLocaleString', options);
}
