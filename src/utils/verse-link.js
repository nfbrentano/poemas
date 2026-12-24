/**
 * Link compartilhável para um trecho do poema (`?versos=3-6`).
 * A URL leva apenas números de verso, contados a partir de 1 sobre os `.line-reveal`.
 */

const VERSE_RANGE_REGEX = /^(\d{1,4})(?:-(\d{1,4}))?$/;
const VERSES_PARAM = 'versos';

/** Devolve `{ start, end }`, ou `null` se o valor for inválido ou não couber no poema. */
export function parseVerseRange(value, totalVerses) {
  const match = VERSE_RANGE_REGEX.exec(String(value ?? ''));
  if (!match) return null;

  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  if (start < 1 || end < start || end > totalVerses) return null;
  return { start, end };
}

/** Versos que têm algum texto dentro da seleção do leitor. */
export function getSelectedVerseRange(selection, root) {
  if (!selection || !root) return null;
  const verses = [];

  root.querySelectorAll('.line-reveal').forEach((line, index) => {
    if (!selection.intersectsNode(line)) return;
    // Recorta a seleção ao verso: tocar a borda de um verso não o inclui
    const part = line.ownerDocument.createRange();
    part.selectNodeContents(line);
    if (selection.compareBoundaryPoints(Range.START_TO_START, part) > 0) {
      part.setStart(selection.startContainer, selection.startOffset);
    }
    if (selection.compareBoundaryPoints(Range.END_TO_END, part) < 0) {
      part.setEnd(selection.endContainer, selection.endOffset);
    }
    if (part.toString().trim()) verses.push(index + 1);
  });

  return verses.length ? { start: verses[0], end: verses[verses.length - 1] } : null;
}

export function buildExcerptUrl(slug, verses) {
  const url = new URL(`${import.meta.env.BASE_URL}poema/${slug}/`, window.location.origin);
  if (verses) {
    const { start, end } = verses;
    url.searchParams.set(VERSES_PARAM, start === end ? `${start}` : `${start}-${end}`);
  }
  return url.href;
}

/** Endereço do poema inteiro, para quando a página foi aberta por um link de trecho. */
export function withoutVerseParam(href) {
  const url = new URL(href);
  if (!url.searchParams.has(VERSES_PARAM)) return href;
  url.searchParams.delete(VERSES_PARAM);
  return url.href;
}

/** Destaca os versos, revela suas estrofes e devolve o primeiro deles. */
export function highlightVerses(root, { start, end }) {
  const lines = Array.from(root.querySelectorAll('.line-reveal')).slice(start - 1, end);
  lines.forEach(line => {
    line.classList.add('verse-highlight');
    line.closest('.stagger-reveal')?.classList.add('revealed');
  });
  return lines[0] || null;
}
