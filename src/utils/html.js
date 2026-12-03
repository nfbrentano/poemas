/**
 * Escapes special HTML characters to prevent XSS.
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\//g, '&#x2F;');
}

/**
 * Safely strips HTML tags from a string, preserving line breaks.
 * Strips dangerous tags (script, style, noscript, iframe) and comments,
 * and iterates until all tags are removed to prevent multi-character bypasses.
 * @param {string} html
 * @returns {string}
 */
export function stripHtml(html) {
  if (typeof html !== 'string' || !html) return '';
  let result = html;

  let prev;
  // Remove HTML comments repeatedly until string stabilizes (CodeQL #46)
  do {
    prev = result;
    result = result.replace(/<!--[\s\S]*?-->/g, '');
  } while (result !== prev);

  // Remove script, style, noscript, and iframe tags along with their content repeatedly until stable.
  // Support whitespace or attributes in closing tags (e.g. </script >) to prevent parser bypass.
  do {
    prev = result;
    result = result.replace(/<(?:script|style|noscript|iframe)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|iframe)\s*[^>]*>/gi, '');
  } while (result !== prev);

  // Convert block formatting to preserved line breaks
  result = result
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/pre\s*>/gi, '\n\n')
    .replace(/<\/p\s*>/gi, '\n\n')
    .replace(/<\/div\s*>/gi, '\n');

  // Strip all remaining tags until string stabilizes
  do {
    prev = result;
    result = result.replace(/<[^>]*>/g, '');
  } while (result !== prev);

  return result.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Sanitizes a URL, allowing only safe protocols (http, https, safe data:image/, or relative paths).
 * Returns empty string if the URL is invalid or uses an unsafe protocol (e.g., javascript:).
 * @param {string} url
 * @returns {string}
 */
export function sanitizeUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  // Block javascript:, vbscript:, and control characters
  if (/^(?:javascript|vbscript):/i.test(trimmed) || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
    return '';
  }

  // Safe relative URL starting with single slash
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    return trimmed;
  }

  // Allow safe raster base64 data URIs for images (block svg+xml)
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    return '';
  }

  return '';
}

/**
 * Normalizes text for search by stripping HTML, removing diacritics, and converting to lowercase.
 * @param {string} text
 * @returns {string}
 */
export function normalizeForSearch(text) {
  if (typeof text !== 'string') return '';
  return stripHtml(text)
    .normalize('NFD')
    .replace(/[\p{Diacritic}]/gu, '')
    .toLowerCase();
}

let appSafeHtmlPolicy = null;
function getAppSafeHtmlPolicy() {
  if (appSafeHtmlPolicy !== null) return appSafeHtmlPolicy;
  if (typeof window !== 'undefined' && window.trustedTypes && typeof window.trustedTypes.createPolicy === 'function') {
    try {
      appSafeHtmlPolicy = window.trustedTypes.createPolicy('app-safe-html', {
        createHTML: (s) => s,
      });
    } catch (_) {
      appSafeHtmlPolicy = false;
    }
  } else {
    appSafeHtmlPolicy = false;
  }
  return appSafeHtmlPolicy;
}

/**
 * Safely marks an already escaped or trusted HTML string for innerHTML assignment,
 * ensuring type safety. Recognized as an allowed sanitizer by ESLint no-unsanitized/property.
 * @param {string} html
 * @returns {string}
 */
export function unwrapSafeHTML(html) {
  if (typeof html !== 'string') return '';
  const policy = getAppSafeHtmlPolicy();
  if (policy && typeof policy.createHTML === 'function') {
    return policy.createHTML(html);
  }
  return html;
}
