import { escapeHtml, stripHtml, sanitizeUrl } from './html.js';
import { slugifyTag } from './tags.js';

export const SITE_URL = 'https://nfgbrentano.art.br';
export const AUTHOR_ID = 'https://nfgbrentano.art.br/sobre/#autor';
export const WEBSITE_ID = 'https://nfgbrentano.art.br/#website';
export const DEFAULT_AUTHOR_PHOTO = 'https://firebasestorage.googleapis.com/v0/b/poemas-natanael.firebasestorage.app/o/avatars%2Favatar_1788017538021.jpeg?alt=media&token=e54e38e7-5950-4c47-97a1-9ac1f8bcef15';

/**
 * Escapes characters such as '<' to prevent breaking HTML <script> tags.
 * RF09 & CT03: Returns JSON string with '<' replaced by '\\u003c'.
 */
export function serializeJsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

/**
 * Helper to ensure canonical URLs end with a trailing slash.
 */
export function ensureTrailingSlash(url) {
  if (!url) return SITE_URL + '/';
  if (url.includes('?')) {
    const [path, query] = url.split('?');
    return (path.endsWith('/') ? path : `${path}/`) + (query ? `?${query}` : '');
  }
  return url.endsWith('/') ? url : `${url}/`;
}

/**
 * RF02 & RF03: Schema for the author (Person entity).
 */
export function personSchema(imageUrl = DEFAULT_AUTHOR_PHOTO) {
  return {
    "@context": "https://schema.org",
    "@type": "Person",
    "@id": AUTHOR_ID,
    "name": "Natanael Fernando Gatti Brentano",
    "url": `${SITE_URL}/sobre/`,
    "image": imageUrl || DEFAULT_AUTHOR_PHOTO,
    "description": "Natanael Fernando Gatti Brentano escreve sobre o que sobra do dia. Seus versos buscam capturar a efemeridade do instante e a profundidade das coisas simples.",
    "jobTitle": "Poeta",
    "nationality": {
      "@type": "Country",
      "name": "Brasil"
    },
    "knowsLanguage": "pt-BR",
    "knowsAbout": [
      "Poesia",
      "Literatura Brasileira",
      "Poesia Contemporânea"
    ],
    "sameAs": [
      "https://instagram.com/nfgbrentano",
      "https://github.com/nfbrentano"
    ]
  };
}

/**
 * RF02: ProfilePage schema for /sobre/ whose mainEntity is the Person.
 */
export function profilePageSchema(imageUrl = DEFAULT_AUTHOR_PHOTO) {
  return {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    "@id": `${SITE_URL}/sobre/`,
    "url": `${SITE_URL}/sobre/`,
    "name": "Sobre Natanael Fernando Gatti Brentano",
    "inLanguage": "pt-BR",
    "mainEntity": personSchema(imageUrl)
  };
}

/**
 * FAQPage schema for questions and answers.
 * @param {Array<{ question: string, answer: string }>} items
 */
export function faqPageSchema(items = []) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    "@id": `${SITE_URL}/sobre/#faq`,
    "mainEntity": (items || []).map(item => ({
      "@type": "Question",
      "name": item.question,
      "acceptedAnswer": {
        "@type": "Answer",
        "text": item.answer
      }
    }))
  };
}

/**
 * RF03: WebSite schema for the homepage.
 */
export function websiteSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": WEBSITE_ID,
    "url": `${SITE_URL}/`,
    "name": "Poemas — Natanael Fernando Gatti Brentano",
    "inLanguage": "pt-BR",
    "description": "Coleção de poemas originais em português por Natanael Fernando Gatti Brentano. Temas de amor, natureza e reflexões cotidianas.",
    "publisher": {
      "@id": AUTHOR_ID
    },
    "author": {
      "@id": AUTHOR_ID
    },
    "potentialAction": {
      "@type": "SearchAction",
      "target": `${SITE_URL}/?q={search_term_string}`,
      "query-input": "required name=search_term_string"
    }
  };
}

/**
 * RF02 & RF04: Schema for a poem (CreativeWork & Poem).
 */
export function poemSchema(poem, collections = []) {
  if (!poem) return null;

  const poemSlug = poem.slug || '';
  const poemUrl = ensureTrailingSlash(`${SITE_URL}/poema/${poemSlug}`);
  const publishedDate = poem.published_at ? new Date(poem.published_at).toISOString() : new Date().toISOString();
  const modifiedDate = poem.updated_at ? new Date(poem.updated_at).toISOString() : publishedDate;
  
  const excerpt = poem.excerpt || stripHtml(poem.content || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const plainText = stripHtml(poem.content || '').trim();
  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
  const publishedYear = !isNaN(new Date(publishedDate).getTime())
    ? new Date(publishedDate).getFullYear()
    : new Date().getFullYear();
  const licenseUrl = poem.license || 'https://creativecommons.org/licenses/by-nc-nd/4.0/';

  const websiteRef = { "@id": WEBSITE_ID };
  const collectionRefs = (Array.isArray(collections) ? collections : []).map(col => {
    const slug = typeof col === 'string' ? col : col.slug;
    const name = typeof col === 'string' ? col : col.name;
    return {
      "@type": "CollectionPage",
      "name": name || slug,
      "url": ensureTrailingSlash(`${SITE_URL}/colecao/${slug}`)
    };
  });

  const isPartOf = collectionRefs.length > 0
    ? [websiteRef, ...collectionRefs]
    : websiteRef;

  const keywords = Array.isArray(poem.tags) ? poem.tags : [];
  const imageUrl = poem.image || `${SITE_URL}/og/poema/${poemSlug}.png`;

  const about = keywords.filter(Boolean).map(tag => {
    const slug = slugifyTag(tag);
    const term = {
      "@type": "DefinedTerm",
      "name": tag
    };
    if (slug) {
      term.url = `${SITE_URL}/sentimento/${slug}/`;
    }
    return term;
  });

  const result = {
    "@context": "https://schema.org",
    "@type": ["CreativeWork", "Poem", "Article"],
    "@id": `${poemUrl}#poema`,
    "headline": poem.title || '',
    "name": poem.title || '',
    "abstract": excerpt,
    "text": plainText,
    "genre": "Poetry",
    "inLanguage": "pt-BR",
    "isAccessibleForFree": true,
    "copyrightNotice": "© Natanael Fernando Gatti Brentano",
    "keywords": keywords,
    "about": about,
    "datePublished": publishedDate,
    "dateModified": modifiedDate,
    "copyrightYear": publishedYear,
    "copyrightHolder": {
      "@id": AUTHOR_ID
    },
    "publisher": {
      "@id": AUTHOR_ID
    },
    "license": licenseUrl,
    "author": {
      "@type": "Person",
      "@id": AUTHOR_ID,
      "name": "Natanael Fernando Gatti Brentano",
      "url": `${SITE_URL}/sobre/`
    },
    "wordCount": wordCount,
    "isPartOf": isPartOf,
    "mainEntityOfPage": poemUrl,
    "image": imageUrl,
    "url": poemUrl,
    "speakable": {
      "@type": "SpeakableSpecification",
      "cssSelector": ["#poem-text", ".single-poem header h1"]
    }
  };

  if (poem.written_at) {
    result.dateCreated = poem.written_at;
  }

  if (poem.written_location) {
    result.locationCreated = {
      "@type": "Place",
      "name": poem.written_location
    };
  }

  if (poem.audio_url) {
    const audioUrl = sanitizeUrl(poem.audio_url);
    const lowerAudio = poem.audio_url.toLowerCase();
    const mime = lowerAudio.includes('.m4a') ? 'audio/mp4' : lowerAudio.includes('.wav') ? 'audio/wav' : 'audio/mpeg';
    result.audio = {
      "@type": "AudioObject",
      "name": `Narração de ${poem.title || 'Poema'}`,
      "contentUrl": audioUrl,
      "encodingFormat": mime,
      "description": `Narração em áudio do poema ${poem.title || ''} na voz do autor Natanael Fernando Gatti Brentano.`
    };
  }

  return result;
}

/**
 * RF05: Schema for a single collection page.
 */
export function collectionSchema(col, poems = []) {
  if (!col) return null;

  const colSlug = col.slug || '';
  const colUrl = ensureTrailingSlash(`${SITE_URL}/colecao/${colSlug}`);
  const poemsList = Array.isArray(poems) ? poems : [];

  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": colUrl,
    "url": colUrl,
    "name": col.name || '',
    "description": col.description || `Coleção de poemas: ${col.name || ''}`,
    "inLanguage": "pt-BR",
    "isPartOf": {
      "@id": WEBSITE_ID
    },
    "mainEntity": {
      "@type": "ItemList",
      "numberOfItems": poemsList.length,
      "itemListElement": poemsList.map((p, idx) => ({
        "@type": "ListItem",
        "position": idx + 1,
        "name": p.title || '',
        "url": ensureTrailingSlash(`${SITE_URL}/poema/${p.slug}`)
      }))
    }
  };
}

/**
 * RF06: Schema for the collections catalog page (/colecoes/).
 */
export function collectionsListSchema(collections = []) {
  const colUrl = `${SITE_URL}/colecoes/`;
  const colsList = Array.isArray(collections) ? collections : [];

  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": colUrl,
    "url": colUrl,
    "name": "Coleções e Sentimentos — Natanael Fernando Gatti Brentano",
    "description": "Explore as coleções e séries temáticas de poemas de Natanael Fernando Gatti Brentano.",
    "inLanguage": "pt-BR",
    "isPartOf": {
      "@id": WEBSITE_ID
    },
    "mainEntity": {
      "@type": "ItemList",
      "numberOfItems": colsList.length,
      "itemListElement": colsList.map((col, idx) => ({
        "@type": "ListItem",
        "position": idx + 1,
        "name": col.name || '',
        "url": ensureTrailingSlash(`${SITE_URL}/colecao/${col.slug}`)
      }))
    }
  };
}

/**
 * Schema for the archive and literary timeline page (/arquivo/).
 */
export function archivePageSchema(poems = []) {
  const archiveUrl = ensureTrailingSlash(`${SITE_URL}/arquivo`);
  const poemsList = Array.isArray(poems) ? poems : [];

  return {
    "@context": "https://schema.org",
    "@type": ["CollectionPage", "ItemPage"],
    "@id": `${archiveUrl}#arquivo`,
    "url": archiveUrl,
    "name": "Arquivo e Linha do Tempo Literária — Natanael Fernando Gatti Brentano",
    "description": "Linha do tempo cronológica com marcos literários de todas as obras publicadas desde 2015 por Natanael Fernando Gatti Brentano.",
    "inLanguage": "pt-BR",
    "isPartOf": {
      "@id": WEBSITE_ID
    },
    "mainEntity": {
      "@type": "ItemList",
      "numberOfItems": poemsList.length,
      "itemListElement": poemsList.map((p, idx) => ({
        "@type": "ListItem",
        "position": idx + 1,
        "name": p.title || '',
        "url": ensureTrailingSlash(`${SITE_URL}/poema/${p.slug}`)
      }))
    }
  };
}

/**
 * Schema for a sentiment page (/sentimento/<slug>/).
 * @param {string} sentimentName
 * @param {string} slug
 * @param {object[]} poems
 * @param {string} description
 */
export function sentimentSchema(sentimentName, slug, poems = [], description = '') {
  const sentUrl = ensureTrailingSlash(`${SITE_URL}/sentimento/${slug}`);
  const poemsList = Array.isArray(poems) ? poems : [];

  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": sentUrl,
    "url": sentUrl,
    "name": `Poemas sobre ${sentimentName}`,
    "description": description || `Poemas sobre ${sentimentName.toLowerCase()} de Natanael Fernando Gatti Brentano.`,
    "inLanguage": "pt-BR",
    "isPartOf": {
      "@id": WEBSITE_ID
    },
    "mainEntity": {
      "@type": "ItemList",
      "numberOfItems": poemsList.length,
      "itemListElement": poemsList.map((p, idx) => ({
        "@type": "ListItem",
        "position": idx + 1,
        "name": p.title || '',
        "url": ensureTrailingSlash(`${SITE_URL}/poema/${p.slug}`)
      }))
    }
  };
}

/**
 * Schema for the sentiments catalog page (/sentimentos/).
 * @param {Array<{ name: string, slug: string }>} sentiments
 */
export function sentimentsListSchema(sentiments = []) {
  const sentUrl = `${SITE_URL}/sentimentos/`;
  const list = Array.isArray(sentiments) ? sentiments : [];

  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    "@id": sentUrl,
    "url": sentUrl,
    "name": "Poemas por Sentimento — Natanael Fernando Gatti Brentano",
    "description": "Explore os poemas de Natanael Fernando Gatti Brentano organizados por sentimentos e temas.",
    "inLanguage": "pt-BR",
    "isPartOf": {
      "@id": WEBSITE_ID
    },
    "mainEntity": {
      "@type": "ItemList",
      "numberOfItems": list.length,
      "itemListElement": list.map((s, idx) => ({
        "@type": "ListItem",
        "position": idx + 1,
        "name": s.name || s.slug,
        "url": ensureTrailingSlash(`${SITE_URL}/sentimento/${s.slug}`)
      }))
    }
  };
}

/**
 * RF07: Schema for breadcrumbs (BreadcrumbList).
 * @param {Array<{name: string, url: string}>} items
 */
export function breadcrumbSchema(items = []) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": (items || []).map((item, idx) => ({
      "@type": "ListItem",
      "position": idx + 1,
      "name": item.name,
      "item": ensureTrailingSlash(item.url)
    }))
  };
}

/**
 * RF08 & CA04: Replaces (does not accumulate) JSON-LD script blocks in the document head during SPA navigation.
 */
export function setStructuredData(schemas = []) {
  if (typeof document === 'undefined') return;

  // Remove existing JSON-LD scripts
  document.querySelectorAll('script[type="application/ld+json"]').forEach(el => el.remove());

  const list = Array.isArray(schemas) ? schemas.filter(Boolean) : [schemas].filter(Boolean);
  list.forEach(schema => {
    const script = document.createElement('script');
    script.type = 'application/ld+json';
    script.setAttribute('data-seo', 'true');
    script.textContent = serializeJsonLd(schema);
    document.head.appendChild(script);
  });
}

/**
 * RF07: Renders visible HTML breadcrumbs with <nav aria-label="breadcrumb">.
 * @param {Array<{name: string, url: string}>} items
 */
export function renderBreadcrumbsHtml(items = []) {
  if (!items || items.length === 0) return '';
  const lastIndex = items.length - 1;

  const listItems = items.map((item, idx) => {
    const isLast = idx === lastIndex;
    const name = escapeHtml(item.name || '');

    // For links, convert absolute site URL to relative path if matching site origin (RF06, CA08)
    let href = item.url;
    try {
      const siteOrigin = new URL(SITE_URL).origin;
      const itemUrl = new URL(href, SITE_URL);
      if (itemUrl.origin === siteOrigin) {
        href = `${itemUrl.pathname}${itemUrl.search}${itemUrl.hash}` || '/';
      }
    } catch (_) {}

    if (isLast) {
      return `<li class="breadcrumb-item breadcrumb-current" aria-current="page"><span>${name}</span></li>`;
    }
    const rawSafeHref = sanitizeUrl(href) || '/';
    const safeHref = rawSafeHref
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
    return `<li class="breadcrumb-item"><a href="${safeHref}" class="breadcrumb-link" data-link>${name}</a></li><li class="breadcrumb-separator" aria-hidden="true">›</li>`;
  }).join('');

  return `<nav aria-label="breadcrumb" class="breadcrumb-nav"><ol class="breadcrumb-list">${listItems}</ol></nav>`;
}

/**
 * RF01: Builds a unified @graph JSON-LD structure containing complete WebSite and Person entities
 * along with page-specific entities (Poem, CollectionPage, ProfilePage, BreadcrumbList, etc.) all linked by @id.
 * Ensures deduplication so that each entity @id appears exactly once in @graph.
 *
 * @param {Array|Object} pageEntities Additional entities for the current page
 * @returns {Object} JSON-LD @graph root object
 */
export function pageGraphSchema(pageEntities = []) {
  const baseEntities = [websiteSchema(), personSchema()];
  const inputList = Array.isArray(pageEntities)
    ? pageEntities
    : (pageEntities ? [pageEntities] : []);

  const entityMap = new Map();

  const addEntity = (entity) => {
    if (!entity) return;
    if (entity['@graph'] && Array.isArray(entity['@graph'])) {
      entity['@graph'].forEach(addEntity);
      return;
    }

    // Strip @context from individual nodes inside @graph
    const { '@context': _, ...node } = entity;
    const id = node['@id'] || (Array.isArray(node['@type']) ? node['@type'].join('_') : node['@type']);

    if (id) {
      if (entityMap.has(id)) {
        entityMap.set(id, { ...entityMap.get(id), ...node });
      } else {
        entityMap.set(id, node);
      }
    } else {
      entityMap.set(Symbol(), node);
    }
  };

  baseEntities.forEach(addEntity);
  inputList.forEach(addEntity);

  return {
    "@context": "https://schema.org",
    "@graph": Array.from(entityMap.values())
  };
}

export const buildPageGraph = pageGraphSchema;
