import { initializeApp } from 'firebase/app';
import { getFirestore, collection, getDocs, query, where } from 'firebase/firestore';
import fs from 'fs';
import path from 'path';

import { stripHtml, escapeHtml } from '../src/utils/html.js';
import { renderBaseShell } from '../src/utils/shell-template.js';
import { newsletter } from '../src/components/newsletter.js';
import { renderPoemMarkup } from '../src/utils/poem-template.js';
import { renderAboutMarkup, getAboutFaq, DEFAULT_AVATAR_URL, DEFAULT_AUTHOR_BIO } from '../src/utils/about-template.js';
import { renderCollectionMarkup, getPoemRowExcerpt } from '../src/utils/collection-template.js';
import { renderCollectionsPageMarkup } from '../src/utils/collections-template.js';
import { renderArchiveMarkup } from '../src/utils/archive-builder.js';
import { enrichCollectionsWithCurated, mergeRelationsWithCurated } from '../src/data/collections.js';
import { getPoemOfDay } from '../src/utils/poemOfDay.js';
import {
  poemSchema,
  breadcrumbSchema,
  profilePageSchema,
  faqPageSchema,
  collectionSchema,
  collectionsListSchema,
  archivePageSchema,
  sentimentSchema,
  sentimentsListSchema,
  serializeJsonLd,
  pageGraphSchema,
  renderBreadcrumbsHtml
} from '../src/utils/structured-data.js';
import { slugifyTag, formatTag, tagToSlug } from '../src/utils/tags.js';
import { getSentimentIntro, getSentimentName } from '../src/data/sentiments.js';

import { loadFonts, generatePoemOgImage, generateCollectionOgImage, generateDefaultOgImage } from './generate-og-images.js';
import { loadFallbackPoems } from './fallback-data.js';
import { sortPoemsByCollectionRelations } from '../src/utils/collection-order.js';
import { renderMostReadMarkup } from '../src/utils/most-read.js';
import { loadMostReadForBuild } from './most-read-loader.js';
import {
  getFirebaseConfig,
  installFirebaseNodeReferer,
  patchFirebaseAuthReferer,
  readBuildDataCache,
  writeBuildDataCache
} from './build-data-cache.js';


// Note: Run this with node --env-file=.env.local scripts/prerender.js

/**
 * Safely removes all JSON-LD script tags, iterating until stabilized (RF08, CA10).
 * Prevents incomplete multi-character sanitization issues.
 * @param {string} html
 * @returns {string}
 */
export function removeJsonLdScripts(html) {
  if (typeof html !== 'string' || !html) return '';
  const regex = /<script\s+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi;
  let prev;
  let result = html;
  do {
    prev = result;
    result = result.replace(regex, '');
  } while (result !== prev);
  return result;
}

/**
 * Ensures a single <meta name="robots" content="..."> tag in <head>,
 * replacing any inherited tag instead of duplicating it.
 * @param {string} html
 * @param {string} [robotsValue='index, follow']
 * @returns {string}
 */
export function setRobotsMeta(html, robotsValue = 'index, follow') {
  if (typeof html !== 'string' || !html) return '';
  const safeValue = escapeHtml(robotsValue || 'index, follow');
  const tag = `<meta name="robots" content="${safeValue}" />`;
  const existingRe = /<meta\s+name=["']robots["'][^>]*>/i;
  if (existingRe.test(html)) {
    let replaced = false;
    return html.replace(/<meta\s+name=["']robots["'][^>]*>/gi, () => {
      if (!replaced) {
        replaced = true;
        return tag;
      }
      return '';
    });
  }
  return html.replace(/<\/head>/i, `  ${tag}\n</head>`);
}

const baseUrl = 'https://nfgbrentano.art.br/'; 

// Remove og:image:* herdadas do template antes de inserir as da página (evita duplicatas conflitantes).
const OG_IMAGE_EXTRAS_RE = /\s*<meta property="og:image:(?:width|height|type|alt)" content="[^"]*"\s*\/?>/gi;

// Descrições de meta tags em linha única (versos trazem quebras de linha) e com tamanho limitado.
function metaDescAttr(text, max = 200) {
  let clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length > max) clean = clean.slice(0, max - 3).trimEnd() + '...';
  return escapeHtml(clean);
}

export function getExcerpt(poem, limit = 160) {
  if (poem.excerpt && poem.excerpt.trim()) {
    return poem.excerpt.trim();
  }
  const cleanContent = stripHtml(poem.content || '');
  if (cleanContent.length <= limit) return cleanContent;
  return cleanContent.slice(0, limit - 3) + '...';
}

/**
 * Selects related poems with deterministic rotation within equal-score tiers (RF06, CA08).
 * Ensures internal links are distributed across all poems rather than clustering on the first 3.
 * @param {object} poem
 * @param {object[]} allPoems
 * @param {number} [poemIndex=0]
 * @param {object[]} [collectionsData=[]]
 * @param {number} [maxCount=4]
 * @returns {Array<{ id: string, slug: string, title: string, excerpt: string }>}
 */
export function selectRelatedPoems(poem, allPoems = [], poemIndex = undefined, collectionsData = [], maxCount = 4) {
  const resolvedIndex = typeof poemIndex === 'number'
    ? poemIndex
    : Math.max(0, allPoems.findIndex(p => p && (p.id === poem.id || p.slug === poem.slug)));
  const poemTagSlugs = new Set((poem.tags || []).map(t => slugifyTag(t)).filter(Boolean));
  const poemCols = new Set([...(poem.collection_slugs || []), ...(Array.isArray(collectionsData) ? collectionsData : []).map(c => c.slug).filter(Boolean)]);
  const otherPoems = allPoems.filter(p => p && p.id !== poem.id && p.slug !== poem.slug);

  const tiersMap = new Map();
  otherPoems.forEach(p => {
    let score = 0;
    if (Array.isArray(p.tags)) {
      p.tags.forEach(t => {
        const s = slugifyTag(t);
        if (s && poemTagSlugs.has(s)) score += 2;
      });
    }
    if (Array.isArray(p.collection_slugs)) {
      p.collection_slugs.forEach(c => {
        if (c && poemCols.has(c)) score += 3;
      });
    }
    if (!tiersMap.has(score)) tiersMap.set(score, []);
    tiersMap.get(score).push(p);
  });

  const sortedScores = Array.from(tiersMap.keys()).sort((a, b) => b - a);
  const selected = [];

  for (const score of sortedScores) {
    if (selected.length >= maxCount) break;
    const tier = tiersMap.get(score);
    const offset = tier.length > 0 ? ((resolvedIndex * 3) % tier.length) : 0;
    const rotated = [...tier.slice(offset), ...tier.slice(0, offset)];
    for (const candidate of rotated) {
      if (selected.length >= maxCount) break;
      selected.push({
        id: candidate.id,
        slug: candidate.slug,
        title: candidate.title,
        excerpt: getExcerpt(candidate, 120)
      });
    }
  }

  return selected;
}

function getCriticalCss() {
  const variablesCssPath = path.resolve(process.cwd(), 'src/styles/variables.css');
  let varsCss = '';
  if (fs.existsSync(variablesCssPath)) {
    varsCss = fs.readFileSync(variablesCssPath, 'utf-8');
  }

  const criticalLayoutCss = `
* { margin: 0; padding: 0; box-sizing: border-box; }
:focus-visible { outline: 2px solid var(--accent-subtle); outline-offset: 4px; border-radius: 2px; }
body {
  background-color: var(--bg-primary);
  color: var(--text-primary);
  font-family: var(--font-body);
  line-height: 1.7;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  overflow-x: hidden;
  font-size: 18px;
  transition: var(--transition-theme);
}
a { color: inherit; text-decoration: none; transition: color var(--transition-fast), border-color var(--transition-fast); }
a:hover { color: var(--accent-subtle); }
h1, h2, h3, h4, h5, h6 { font-family: var(--font-display); font-weight: 400; line-height: 1.2; color: var(--text-primary); }
button { cursor: pointer; font-family: var(--font-ui); font-size: var(--btn-font-size); border: none; background: none; transition: all var(--transition-fast); }
.container { max-width: var(--container-main); margin: 0 auto; padding: 0 var(--space-lg); width: 100%; }
.header-container { max-width: 1200px; margin: 0 auto; padding: 0 var(--space-lg); display: flex; justify-content: space-between; align-items: center; width: 100%; }
.site-content { min-height: 80vh; padding-top: var(--space-sm); }
.site-header {
  position: fixed; top: 0; left: 0; right: 0; height: var(--header-height);
  background: var(--header-bg); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border-subtle); z-index: var(--z-header); display: flex; align-items: center;
  transition: background var(--transition-theme), border-color var(--transition-theme);
}
.site-header .logo { font-family: var(--font-display); font-size: 1.4rem; font-weight: 400; letter-spacing: -0.01em; color: var(--text-primary); }
.main-nav { display: flex; align-items: center; }
.main-nav ul { display: flex; list-style: none; gap: var(--space-lg); }
.poem-container { max-width: var(--container-poetry); margin: 0 auto; padding: 0 0 var(--space-xl); min-height: calc(100vh - var(--header-height)); }
.single-poem header { text-align: center; margin-bottom: var(--space-2xl); }
.single-poem header h1 { font-size: clamp(2rem, 5vw, 3.2rem); margin-bottom: var(--space-sm); font-weight: 400; letter-spacing: -0.02em; line-height: 1.15; }
.poem-meta { display: flex; justify-content: center; align-items: center; gap: var(--space-sm); color: var(--text-secondary); font-size: 0.9rem; font-family: var(--font-ui); margin-bottom: var(--space-md); }
.reading-settings-trigger-container { display: flex; justify-content: center; margin-top: var(--space-xs); }
.btn-reading-settings { font-family: var(--font-display); font-size: 1.1rem; font-weight: 600; padding: 4px 12px; border-radius: 20px; border: 1px solid var(--border-subtle); color: var(--text-secondary); background: var(--bg-surface); }
.poem-content { font-family: var(--font-poem); font-size: var(--poem-font-size, 1.25rem); line-height: var(--poem-line-height, 1.9); color: var(--text-primary); margin: var(--space-2xl) auto; max-width: 100%; }
.stanza { margin-bottom: var(--space-xl); display: block; }
.line-reveal { display: block; }
.poem-narration-player { margin: var(--space-xl) auto; padding: var(--space-md); border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-elevated); }
.fade-in { animation: fadeIn 0.4s ease-out forwards; }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
.site-footer { border-top: 1px solid var(--border-subtle); padding: var(--space-2xl) 0; margin-top: var(--space-4xl); font-size: 0.85rem; color: var(--text-muted); }
.footer-grid { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: var(--space-md); }
.footer-social { display: flex; align-items: center; gap: var(--space-sm); }
.site-header { display: none !important; }
.mobile-brand { text-align: center; padding: var(--space-sm) var(--space-md) 0 var(--space-md); font-family: var(--font-display); font-size: 0.9rem; text-transform: uppercase; letter-spacing: 2px; color: var(--text-muted); }
.bottom-sheet-overlay, .bottom-sheet { display: none; }
.bottom-nav { position: fixed; bottom: 0; left: 0; right: 0; height: 56px; background: var(--bg-elevated); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border-top: 1px solid var(--border-subtle); display: flex; justify-content: center; align-items: center; z-index: var(--z-nav, 500); }
.bottom-nav-inner { display: flex; width: 100%; max-width: 680px; height: 100%; margin: 0 auto; align-items: center; justify-content: space-around; }
.bottom-nav-item { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; font-size: 0.65rem; color: var(--text-muted); gap: 4px; text-decoration: none; }
.home-hero { text-align: center; padding: var(--space-xl) 0 var(--space-lg); max-width: var(--container-main); margin: 0 auto; }
.home-title { font-family: var(--font-display); font-size: clamp(1.6rem, 3.5vw, 2.2rem); font-weight: 300; color: var(--text-primary); margin-bottom: var(--space-xs); letter-spacing: -0.01em; line-height: 1.25; }
.home-description { font-family: var(--font-poem); font-size: 1rem; color: var(--text-secondary); line-height: 1.7; max-width: 580px; margin: 0 auto; }
.home-description a { color: var(--accent-subtle); text-decoration: underline; text-underline-offset: 3px; }
.most-read { max-width: var(--container-main); margin: 0 auto var(--space-lg) auto; padding: var(--space-lg) 0; border-bottom: 1px solid var(--border-subtle); width: 100%; }
.most-read-heading { font-family: var(--font-ui); font-size: 0.75rem; font-weight: 500; color: var(--text-muted); text-transform: uppercase; letter-spacing: 2px; text-align: center; margin-bottom: var(--space-md); }
.most-read-list { list-style: none; display: grid; gap: 2px; max-width: 680px; margin: 0 auto; }
.most-read-link { display: flex; align-items: baseline; gap: var(--space-md); min-block-size: 44px; padding: var(--space-xs) var(--space-sm); text-decoration: none; color: inherit; }
.most-read-rank { font-family: var(--font-ui); font-size: 0.85rem; color: var(--accent-subtle); font-variant-numeric: tabular-nums; flex-shrink: 0; min-inline-size: 1.25rem; }
.most-read-title { font-family: var(--font-display); font-size: clamp(1.1rem, 1rem + 1vw, 1.35rem); color: var(--text-primary); min-inline-size: 0; }
@media (max-width: 768px) {
  .site-header { display: none !important; }
  .site-content { padding-top: calc(env(safe-area-inset-top, 0px) + var(--space-xs)); padding-bottom: 70px; }
  .home-hero { padding: var(--space-lg) 0 var(--space-md); }
  .home-title { font-size: 1.6rem; }
  .home-description { font-size: 0.95rem; padding: 0 var(--space-sm); }
}
  `;

  const combined = (varsCss + '\n' + criticalLayoutCss)
    .replace(/\/\*[\s\S]*?\*\//g, '') // remove comments
    .replace(/\s+/g, ' ')
    .replace(/\s*([:;{}])\s*/g, '$1')
    .trim();

  return combined;
}

function renderBaseLayout({ mainContent = '', dataPrerendered = '' }) {
  const mainAttrs = dataPrerendered ? `data-prerendered="${escapeHtml(dataPrerendered)}"` : '';
  return renderBaseShell({
    mainContentHtml: mainContent,
    mainAttrs,
    baseUrl: '/',
    hideMobileBrand: dataPrerendered === '/'
  });
}

export function renderHomeMarkup({ poems, podPoem, allCollections = [], qualifyingSentiments = [], mostReadPoems = [] }) {
  const podExcerpt = podPoem ? getExcerpt(podPoem, 160) : '';
  const podHasAudio = Boolean(podPoem && podPoem.audio_url && String(podPoem.audio_url).trim());
  const podAudioBadge = podHasAudio ? ' <span class="audio-badge" aria-label="Com narração em áudio" title="Com narração em áudio">🔊</span>' : '';
  const mostReadHtml = renderMostReadMarkup(mostReadPoems, { baseUrl: '/' });
  const displayPoems = podPoem ? poems.filter(p => p.id !== podPoem.id) : poems;
  const recentPoems = displayPoems.slice(0, 20);
  const featuredPoem = recentPoems[0];
  const featuredExcerpt = featuredPoem ? getExcerpt(featuredPoem, 160) : '';
  const featuredDateStr = featuredPoem ? new Date(featuredPoem.published_at).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }) : '';
  
  let poemRowsHtml = '';
  if (featuredPoem) {
    let lastYear = new Date(featuredPoem.published_at).getFullYear();
    for (let i = 1; i < recentPoems.length; i++) {
      const p = recentPoems[i];
      const year = new Date(p.published_at).getFullYear();
      if (lastYear !== year) {
        poemRowsHtml += `<h3 class="year-separator" style="font-family: var(--font-display); font-size: 1.5rem; color: var(--text-muted); margin: var(--space-xl) 0 var(--space-md) 0; border-bottom: 1px solid var(--border-subtle); padding-bottom: var(--space-xs);">${year}</h3>`;
        lastYear = year;
      }
      poemRowsHtml += `
      <article class="poem-row fade-in">
        <a href="/poema/${p.slug}/" data-link class="poem-row-link">
          <h3 class="poem-row-title">${escapeHtml(p.title)}</h3>
          <span class="poem-row-year">${year}</span>
        </a>
      </article>`;
    }
  }

  // Tags counts for sentiments preview
  const tagCounts = {};
  poems.forEach(p => {
    (p.tags || []).forEach(t => {
      if (t) tagCounts[t] = (tagCounts[t] || 0) + 1;
    });
  });
  const topTags = Object.entries(tagCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(e => e[0]);

  const archiveIndexHtml = poems.length > 0 ? `
    <details class="home-archive-index" style="margin-top: var(--space-2xl); border-top: 1px solid var(--border-subtle); padding-top: var(--space-lg);">
      <summary style="cursor: pointer; font-family: var(--font-ui); font-size: 0.9rem; color: var(--text-muted); text-align: center; list-style: none;">
        Explorar índice completo do acervo (${poems.length} poemas${qualifyingSentiments.length > 0 ? ` e ${qualifyingSentiments.length} sentimentos` : ''})
      </summary>
      <div class="archive-index-body" style="margin-top: var(--space-lg);">
        <div style="text-align: center; margin-bottom: var(--space-lg);">
          <a href="/arquivo/" data-link class="btn-secondary" style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.9rem; padding: 6px 16px; border-radius: 20px;">
            📅 Ver linha do tempo completa e marcos da obra →
          </a>
        </div>
        ${qualifyingSentiments.length > 0 ? `
        <div class="archive-sentiments-block" style="margin-bottom: var(--space-xl);">
          <h2 style="font-family: var(--font-display); font-size: 1.2rem; margin-bottom: var(--space-sm);">Sentimentos e Temas</h2>
          <div style="display: flex; flex-wrap: wrap; gap: 0.5rem;">
            <a href="/sentimentos/" data-link class="filter-chip">Todos os sentimentos</a>
            ${qualifyingSentiments.map(s => `<a href="/sentimento/${escapeHtml(s.slug)}/" data-link class="filter-chip">${escapeHtml(s.name)} (${s.poems ? s.poems.length : (s.count || 0)})</a>`).join('')}
          </div>
        </div>
        ` : ''}
        <div class="archive-poems-block">
          <h2 style="font-family: var(--font-display); font-size: 1.2rem; margin-bottom: var(--space-sm);">Todos os Poemas Publicados</h2>
          <ul style="list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 0.5rem 1rem; padding: 0;">
            ${poems.map(p => `<li><a href="/poema/${escapeHtml(p.slug)}/" data-link style="font-size: 0.9rem; color: var(--text-secondary);">${escapeHtml(p.title)}</a></li>`).join('')}
          </ul>
        </div>
      </div>
    </details>
  ` : '';

  return `
  <div class="home-layout">
    <section class="home-hero">
      <h1 class="home-title">Poemas de Natanael Fernando Gatti Brentano</h1>
      <p class="home-description">
        Poesia brasileira contemporânea em língua portuguesa. Reflexões sobre o tempo, o amor, a efemeridade e a beleza das coisas simples do cotidiano. O acervo reúne atualmente ${poems.length} poemas publicados em ${allCollections.length} coleções temáticas. Conheça as <a href="/colecoes/" data-link>coleções temáticas</a>, explore por <a href="/sentimentos/" data-link>sentimentos</a> e saiba mais <a href="/sobre/" data-link>sobre o autor</a>.
      </p>
    </section>

    ${podPoem ? `
    <section class="poem-of-day fade-in">
      <p class="pod-label">— poema do dia —</p>
      <a href="/poema/${podPoem.slug}/" data-link class="pod-link">
        <h2 class="pod-title">${escapeHtml(podPoem.title)}${podAudioBadge}</h2>
        <p class="pod-excerpt">${escapeHtml(podExcerpt)}</p>
      </a>
    </section>
    ` : ''}

    <div id="continue-reading-slot"></div>

    ${mostReadHtml}

    <section class="poems-list fade-in" style="padding-top: var(--space-xl);">
      <div class="discovery-filters" style="margin-bottom: var(--space-xl);">
        <div class="filter-section">
          <div class="filter-group">
            <span class="filter-label">Sentimentos:</span>
            <div class="filter-chips">
              <a href="/" data-link class="filter-chip active">Todos</a>
              ${topTags.map(tag => `<a href="/sentimento/${tagToSlug(tag)}/" data-link class="filter-chip">${escapeHtml(tag)}</a>`).join('')}
              <a href="/sentimentos/" data-link class="filter-chip">Ver todos →</a>
            </div>
          </div>
        </div>
      </div>

      <div class="list-container">
        ${featuredPoem ? `
        <article class="poem-featured fade-in">
          <a href="/poema/${featuredPoem.slug}/" data-link>
            <h2 class="featured-title">${escapeHtml(featuredPoem.title)}</h2>
            <div class="featured-excerpt">${escapeHtml(featuredExcerpt)}</div>
            <div class="featured-meta">
              <span>${featuredDateStr}</span>
            </div>
          </a>
          <div class="featured-actions" style="display: flex; gap: 1rem; margin-top: 1rem;">
            <button class="featured-share-btn btn-secondary btn-sm" data-platform="whatsapp" data-slug="${featuredPoem.slug}" data-title="${escapeHtml(featuredPoem.title)}">WhatsApp</button>
            <button class="featured-share-btn btn-secondary btn-sm" data-platform="twitter" data-slug="${featuredPoem.slug}" data-title="${escapeHtml(featuredPoem.title)}">X (Twitter)</button>
          </div>
          <div class="featured-separator"></div>
        </article>
        ` : ''}
        ${poemRowsHtml}
      </div>

      <div class="pagination-container">
        <p class="pagination-status" style="text-align: center; color: var(--text-muted); font-size: 0.85rem; margin-top: var(--space-lg);">Mostrando ${recentPoems.length} de ${poems.length}</p>
      </div>
      
      <div class="random-home-container">
        <a href="/aleatorio" data-link class="random-home-link">→ Poema aleatório</a>
      </div>

      ${archiveIndexHtml}
    </section>

    ${newsletter.render()}
  </div>
  `;
}

async function prerender() {
  try {
    const distDir = path.resolve(process.cwd(), 'dist');
    const templatePath = path.join(distDir, 'index.html');

    if (!fs.existsSync(templatePath)) {
      console.error(`Vite build output template not found at: ${templatePath}`);
      console.error('Please run "npm run build" or "vite build" first.');
      process.exit(1);
    }

    let firebaseApp = null;
    let db = null;
    let poems = [];
    let allCollections = [];
    let collectionPoems = [];
    let usedFirestorePoems = false;
    const firebaseConfig = getFirebaseConfig();

    const ensureFirestore = () => {
      if (!db && firebaseConfig.apiKey) {
        installFirebaseNodeReferer();
        firebaseApp = initializeApp(firebaseConfig);
        db = getFirestore(firebaseApp);
      }
      return { app: firebaseApp, db };
    };

    const cached = firebaseConfig.apiKey ? readBuildDataCache() : null;

    if (!firebaseConfig.apiKey) {
      console.warn('[Prerender] Firebase apiKey missing, using local fallback poems.');
      poems = loadFallbackPoems();
      allCollections = enrichCollectionsWithCurated([]);
      collectionPoems = mergeRelationsWithCurated([], poems, allCollections);
    } else if (cached && Array.isArray(cached.poems) && cached.poems.length > 0 && Array.isArray(cached.rawCollections) && Array.isArray(cached.rawCollectionPoems)) {
      console.log('[Prerender] Reutilizando poemas e coleções do cache compartilhado de build (0 leituras duplicadas).');
      poems = cached.poems.map(p => ({ ...p }));
      usedFirestorePoems = true;
      allCollections = enrichCollectionsWithCurated(cached.rawCollections);
      collectionPoems = mergeRelationsWithCurated(cached.rawCollectionPoems, poems, allCollections);
    } else {
      ensureFirestore();

      console.log('Fetching published poems, collections and relations for pre-rendering...');
      const poemsQuery = query(
        collection(db, 'poems'),
        where('status', '==', 'published')
      );
      const [poemsSnapshot, collectionsSnapshot, collectionPoemsSnapshot] = await Promise.all([
        getDocs(poemsQuery),
        getDocs(collection(db, 'collections')).catch(() => ({ docs: [] })),
        getDocs(collection(db, 'collection_poems')).catch(() => ({ docs: [] }))
      ]);

      poems = poemsSnapshot.docs.map(doc => {
        const data = doc.data();
        return { id: doc.id, ...data };
      });
      usedFirestorePoems = poems.length > 0;

      const rawCollections = collectionsSnapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));
      allCollections = enrichCollectionsWithCurated(rawCollections);

      const rawCollectionPoems = collectionPoemsSnapshot.docs ? collectionPoemsSnapshot.docs.map(doc => doc.data()) : [];
      collectionPoems = mergeRelationsWithCurated(rawCollectionPoems, poems, allCollections);

      if (poems.length === 0) {
        // RF01/CA01: com apiKey presente, 0 poemas é sinal de falha no Firestore — abortar o build.
        // Fallback silencioso só é permitido quando apiKey não está definida (ambiente sem credenciais).
        console.error('[Prerender] ERRO: Firestore retornou 0 poemas com apiKey definida. Build abortado para evitar publicação de conteúdo vazio.');
        process.exit(1);
      } else {
        writeBuildDataCache({
          poems,
          rawCollections,
          rawCollectionPoems
        });
      }
    }

    let mostReadPoems = [];
    if (cached && Array.isArray(cached.mostReadPoems)) {
      mostReadPoems = cached.mostReadPoems;
    } else if (usedFirestorePoems && firebaseConfig.apiKey) {
      try {
        const { app, db: firestoreDb } = ensureFirestore();
        let auth = null;
        if (process.env.FIREBASE_ADMIN_EMAIL && process.env.FIREBASE_ADMIN_PASSWORD) {
          const { getAuth } = await import('firebase/auth');
          auth = patchFirebaseAuthReferer(getAuth(app));
        }
        mostReadPoems = await loadMostReadForBuild({ db: firestoreDb, auth, poems });
        writeBuildDataCache({ mostReadPoems });
      } catch (mrErr) {
        console.warn('[Prerender] Falha ao carregar poemas mais lidos:', mrErr.message);
      }
    }
    const poemToColsMap = new Map();
    const colToPoemsMap = new Map();
    collectionPoems.forEach(cp => {
      if (!poemToColsMap.has(cp.poem_id)) poemToColsMap.set(cp.poem_id, []);
      poemToColsMap.get(cp.poem_id).push({ collection_id: cp.collection_id, order: cp.order });

      if (!colToPoemsMap.has(cp.collection_id)) colToPoemsMap.set(cp.collection_id, []);
      colToPoemsMap.get(cp.collection_id).push({ poem_id: cp.poem_id, order: cp.order });
    });

    // Sort published poems by date published ascending for previous/next calculation
    poems.sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime());
    const sortedPoemsDesc = [...poems].sort((a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime());

    // Build sentiment map early so it is available for /colecoes/ and Home pre-rendering
    const sentimentMap = new Map();
    poems.forEach(poem => {
      const tags = Array.isArray(poem.tags) ? poem.tags : [];
      tags.forEach(t => {
        const slug = slugifyTag(t);
        if (!slug) return;
        if (!sentimentMap.has(slug)) {
          sentimentMap.set(slug, {
            slug,
            name: getSentimentName(slug, formatTag(t)),
            poems: []
          });
        }
        sentimentMap.get(slug).poems.push(poem);
      });
    });

    const allSentiments = Array.from(sentimentMap.values());
    const qualifyingSentiments = allSentiments
      .filter(s => s.poems.length >= 3)
      .sort((a, b) => b.poems.length - a.poems.length || a.name.localeCompare(b.name));

    const collectionsWithCounts = allCollections.map(col => {
      const associatedRelations = colToPoemsMap.get(col.id) || [];
      const poemIdSet = new Set(associatedRelations.map(r => r.poem_id));
      const colPoemsCount = poems.filter(p => poemIdSet.has(p.id) || (p.collection_slugs && p.collection_slugs.includes(col.slug))).length;
      return { ...col, poemCount: colPoemsCount, collection_poems: [{ count: colPoemsCount }] };
    }).sort((a, b) => b.poemCount - a.poemCount || (a.name || '').localeCompare(b.name || ''));

    console.log(`Found ${poems.length} poems to pre-render.`);
    let originalHtml = fs.readFileSync(templatePath, 'utf-8');
    // Reset <div id="app"> to empty in case dist/index.html was already prerendered in a previous run
    originalHtml = originalHtml.replace(/<div id="app">[\s\S]*?<\/body>/i, '<div id="app"></div>\n  </body>');

    await loadFonts();
    const defaultOgImage = await generateDefaultOgImage();

    // RF04: Inline critical CSS (~6-8 KB < 14 KB), keep external stylesheet <link> for browser caching
    const criticalCss = getCriticalCss();
    const criticalCssTag = `<style id="critical-css">${criticalCss}</style>`;
    
    // Inject critical CSS right before </head> if not already present
    if (!originalHtml.includes('id="critical-css"')) {
      originalHtml = originalHtml.replace(/<\/head>/i, `  ${criticalCssTag}\n</head>`);
    }

    // RF03: Ensure WebSite structured data is present in dist/index.html
    if (!originalHtml.includes('"@type":"WebSite"') && !originalHtml.includes('"@type": "WebSite"')) {
      const homeLd = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(pageGraphSchema())}</script>`;
      originalHtml = originalHtml.replace(/<\/head>/i, `  ${homeLd}\n</head>`);
    }

    // Write back critical CSS to dist/index.html
    fs.writeFileSync(templatePath, originalHtml, 'utf-8');

    let count = 0;
    for (let i = 0; i < poems.length; i++) {
      const poem = poems[i];
      const prevPoem = i > 0 ? poems[i - 1] : null;
      const nextPoem = i < poems.length - 1 ? poems[i + 1] : null;

      const prevSlug = prevPoem ? prevPoem.slug : '';
      const prevTitle = prevPoem ? prevPoem.title : '';
      const nextSlug = nextPoem ? nextPoem.slug : '';
      const nextTitle = nextPoem ? nextPoem.title : '';

      // Find collections associated with this poem
      const associatedColIds = new Set((poemToColsMap.get(poem.id) || []).map(r => r.collection_id));
      const collectionsData = allCollections.filter(c => 
        associatedColIds.has(c.id) || (poem.collection_slugs && poem.collection_slugs.includes(c.slug))
      );

      // RF06 & CA08: Select related poems with deterministic rotation across equal-score tiers (up to 4)
      const relatedPoems = selectRelatedPoems(poem, poems, i, collectionsData, 4);

      const excerpt = getExcerpt(poem);
      const title = `${poem.title} — Natanael Fernando Gatti Brentano`;
      const url = `${baseUrl}poema/${poem.slug}/`;
      const generatedOgPath = await generatePoemOgImage(poem);
      const ogImage = `${baseUrl.replace(/\/$/, '')}${generatedOgPath}`;
      poem.image = ogImage; // Inject into poem object so structured-data uses it
      const publishedDateObj = new Date(poem.published_at);
      const publishedIso = !isNaN(publishedDateObj.getTime()) ? publishedDateObj.toISOString() : new Date().toISOString();
      const publishedDateYmd = publishedIso.slice(0, 10).replace(/-/g, '/');
      const modifiedIso = poem.updated_at ? new Date(poem.updated_at).toISOString() : null;
      const modifiedDateYmd = modifiedIso ? modifiedIso.slice(0, 10).replace(/-/g, '/') : null;

      // JSON-LD Structured Data (RF04 & RF07)
      const primaryCol = collectionsData && collectionsData.length > 0 ? collectionsData[0] : null;
      const breadcrumbItems = primaryCol ? [
        { name: 'Início', url: baseUrl },
        { name: primaryCol.name, url: `${baseUrl}colecao/${primaryCol.slug}/` },
        { name: poem.title, url }
      ] : [
        { name: 'Início', url: baseUrl },
        { name: poem.title, url }
      ];

      const poemLd = poemSchema(poem, collectionsData);
      const breadcrumbLd = breadcrumbSchema(breadcrumbItems);
      const poemGraph = pageGraphSchema([poemLd, breadcrumbLd]);
      const jsonLdScript = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(poemGraph)}</script>`;

      // Tags meta dinâmicas adicionais
      let articleMeta = `
    <meta property="article:published_time" content="${publishedIso}" />
    <meta property="article:author" content="Natanael Fernando Gatti Brentano" />`;
      if (modifiedIso) {
        articleMeta += `\n    <meta property="article:modified_time" content="${modifiedIso}" />`;
      }
      if (poem.tags && Array.isArray(poem.tags)) {
        poem.tags.forEach(tag => {
          articleMeta += `\n    <meta property="article:tag" content="${escapeHtml(tag)}" />`;
        });
      }

      // Academic / GEO Citation Meta Tags (Google Scholar, Perplexity, AI Bots)
      let citationMeta = `
    <meta name="citation_title" content="${escapeHtml(poem.title || '')}" />
    <meta name="citation_author" content="Brentano, Natanael Fernando Gatti" />
    <meta name="citation_publication_date" content="${publishedDateYmd}" />
    <meta name="citation_fulltext_html_url" content="${url}" />
    <meta name="citation_language" content="pt" />`;
      if (modifiedDateYmd) {
        citationMeta += `\n    <meta name="citation_online_date" content="${modifiedDateYmd}" />`;
      }

      // CA01 & CA02: Pre-render full poem DOM and embed __DATA__ payload
      const renderedMarkup = renderPoemMarkup({
        poem,
        prevSlug,
        nextSlug,
        prevTitle,
        nextTitle,
        collectionsData,
        relatedPoems,
        baseUrl: '/'
      });

      const poemShell = renderBaseLayout({
        mainContent: renderedMarkup,
        dataPrerendered: `/poema/${poem.slug}`
      });

      const poemDataPayload = {
        poem,
        prev: { slug: prevSlug, title: prevTitle },
        next: { slug: nextSlug, title: nextTitle },
        collections: collectionsData,
        related: relatedPoems
      };
      const dataScriptTag = `\n    <script type="application/json" id="__DATA__">${JSON.stringify(poemDataPayload).replace(/</g, '\\u003c')}</script>`;

      // Modificando as tags meta no HTML original (RF08)
      let modifiedHtml = removeJsonLdScripts(originalHtml);

      // 1. Substituir o título
      modifiedHtml = modifiedHtml.replace(
        /<title>[^<]*<\/title>/i,
        `<title>${escapeHtml(title)}</title>`
      );

      // 2. Substituir Canonical URL
      modifiedHtml = modifiedHtml.replace(
        /<link rel="canonical" href="[^"]*"\s*\/?>/i,
        `<link rel="canonical" href="${url}" />`
      );

      // 3. Substituir Descrição Geral
      modifiedHtml = modifiedHtml.replace(
        /<meta name="description" content="[^"]*"\s*\/?>/i,
        `<meta name="description" content="${metaDescAttr(excerpt)}" />`
      );

      // 4. Substituir Open Graph Tags
      const ogImageType = /\.png(?:[?#]|$)/i.test(ogImage) ? 'image/png' : 'image/jpeg';
      modifiedHtml = modifiedHtml.replace(
        /<meta property="og:title" content="[^"]*"\s*\/?>/i,
        `<meta property="og:title" content="${escapeHtml(title)}" />`
      );
      modifiedHtml = modifiedHtml.replace(
        /<meta property="og:description" content="[^"]*"\s*\/?>/i,
        `<meta property="og:description" content="${metaDescAttr(excerpt)}" />`
      );
      modifiedHtml = modifiedHtml.replace(
        /<meta property="og:url" content="[^"]*"\s*\/?>/i,
        `<meta property="og:url" content="${url}" />`
      );
      modifiedHtml = modifiedHtml.replace(OG_IMAGE_EXTRAS_RE, '');
      modifiedHtml = modifiedHtml.replace(
        /<meta property="og:image" content="[^"]*"\s*\/?>/i,
        `<meta property="og:image" content="${ogImage}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta property="og:image:type" content="${ogImageType}" />\n    <meta property="og:image:alt" content="${escapeHtml(title)}" />`
      );
      modifiedHtml = modifiedHtml.replace(
        /<meta property="og:type" content="[^"]*"\s*\/?>/i,
        `<meta property="og:type" content="article" />`
      );

      // 5. Substituir Twitter Tags
      modifiedHtml = modifiedHtml.replace(
        /<meta name="twitter:title" content="[^"]*"\s*\/?>/i,
        `<meta name="twitter:title" content="${escapeHtml(title)}" />`
      );
      modifiedHtml = modifiedHtml.replace(
        /<meta name="twitter:description" content="[^"]*"\s*\/?>/i,
        `<meta name="twitter:description" content="${metaDescAttr(excerpt)}" />`
      );
      modifiedHtml = modifiedHtml.replace(
        /<meta name="twitter:image" content="[^"]*"\s*\/?>/i,
        `<meta name="twitter:image" content="${ogImage}" />`
      );

      // 6. Inserir metadados extras, JSON-LD e __DATA__ antes de </head>
      modifiedHtml = setRobotsMeta(modifiedHtml, 'index, follow');
      modifiedHtml = modifiedHtml.replace(
        /<\/head>/i,
        `${articleMeta}${citationMeta}${jsonLdScript}${dataScriptTag}\n  </head>`
      );

      // 7. Injetar o shell completo do poema no <div id="app"></div>
      modifiedHtml = modifiedHtml.replace(
        /<div id="app"><\/div>/i,
        `<div id="app">${poemShell}</div>`
      );

      // Definir caminho de escrita do index.html para o poema correspondente
      const poemDir = path.join(distDir, 'poema', poem.slug);
      if (!fs.existsSync(poemDir)) {
        fs.mkdirSync(poemDir, { recursive: true });
      }

      fs.writeFileSync(path.join(poemDir, 'index.html'), modifiedHtml, 'utf-8');
      count++;
    }

    console.log(`Pre-rendering completed! Successfully generated ${count} poem static HTML files.`);

    // Pre-render top-level static pages for direct URL access without 404
    console.log('Generating static HTML for top-level routes...');

    let authorAvatarUrl = DEFAULT_AVATAR_URL;
    let authorBioText = DEFAULT_AUTHOR_BIO;
    if (cached?.siteSettings) {
      authorAvatarUrl = cached.siteSettings.authorAvatarUrl || DEFAULT_AVATAR_URL;
      authorBioText = cached.siteSettings.authorBioText || DEFAULT_AUTHOR_BIO;
    } else if (firebaseConfig.apiKey) {
      try {
        const { db: firestoreDb } = ensureFirestore();
        const settingsSnap = await getDocs(collection(firestoreDb, 'site_settings'));
        settingsSnap.forEach(d => {
          const data = d.data();
          const key = data.key || d.id;
          if (key === 'avatar_url' && data.value) {
            authorAvatarUrl = data.value;
          }
          if (key === 'author_bio' && data.value) {
            authorBioText = data.value;
          }
        });
        writeBuildDataCache({ siteSettings: { authorAvatarUrl, authorBioText } });
      } catch (err) {
        console.warn('Could not fetch site_settings in prerender:', err);
      }
    }

    const staticRoutes = [
      { route: 'sobre', title: 'Sobre Natanael Fernando Gatti Brentano — Poeta', description: 'Biografia, influências e trajetória poética de Natanael Fernando Gatti Brentano.', type: 'profile' },
      { route: 'colecoes', title: 'Coleções e Sentimentos — Natanael Fernando Gatti Brentano', description: 'Explore poemas organizados por séries temáticas e sentimentos.' },
      { route: 'arquivo', title: 'Arquivo e Linha do Tempo Literária — Natanael Fernando Gatti Brentano', description: 'Linha do tempo cronológica com marcos literários de todas as obras publicadas desde 2015 por Natanael Fernando Gatti Brentano.', type: 'website' },
      { route: 'favoritos', title: 'Poemas Favoritos — Natanael Fernando Gatti Brentano', description: 'Seus poemas favoritos salvos para reler e revisitar.', robots: 'noindex, nofollow' },
      { route: 'admin', title: 'Painel Admin — Natanael Fernando Gatti Brentano', description: 'Área administrativa para gestão de poemas e métricas.', robots: 'noindex, nofollow' },
      { route: 'login', title: 'Login Admin — Natanael Fernando Gatti Brentano', description: 'Acesso ao painel administrativo.', robots: 'noindex, nofollow' },
      { route: 'unsubscribe', title: 'Cancelar Inscrição — Natanael Fernando Gatti Brentano', description: 'Cancelamento de inscrição na newsletter de poemas.', robots: 'noindex, nofollow' },
      { route: 'cancelar-inscricao', title: 'Cancelar Inscrição — Natanael Fernando Gatti Brentano', description: 'Cancelamento de inscrição na newsletter de poemas.', robots: 'noindex, nofollow' },
      { route: 'confirmar-inscricao', title: 'Confirmar Inscrição — Natanael Fernando Gatti Brentano', description: 'Confirmação de inscrição na newsletter de poemas.', robots: 'noindex, nofollow' },
      { route: 'confirm-subscription', title: 'Confirmar Inscrição — Natanael Fernando Gatti Brentano', description: 'Confirmação de inscrição na newsletter de poemas.', robots: 'noindex, nofollow' }
    ];

    for (const sr of staticRoutes) {
      const targetDir = path.join(distDir, sr.route);
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const canonicalRouteUrl = `${baseUrl}${sr.route}/`;

      // Remove existing JSON-LD (RF08)
      let html = removeJsonLdScripts(originalHtml)
        .replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(sr.title)}</title>`)
        .replace(/<link rel="canonical" href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${canonicalRouteUrl}" />`)
        .replace(/<meta name="description" content="[^"]*"\s*\/?>/i, `<meta name="description" content="${metaDescAttr(sr.description)}" />`)
        .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${escapeHtml(sr.title)}" />`)
        .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${metaDescAttr(sr.description)}" />`)
        .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/i, `<meta property="og:url" content="${canonicalRouteUrl}" />`)
        .replace(/<meta name="twitter:title" content="[^"]*"\s*\/?>/i, `<meta name="twitter:title" content="${escapeHtml(sr.title)}" />`)
        .replace(/<meta name="twitter:description" content="[^"]*"\s*\/?>/i, `<meta name="twitter:description" content="${metaDescAttr(sr.description)}" />`)
        .replace(OG_IMAGE_EXTRAS_RE, '')
        .replace(/<meta property="og:image" content="[^"]*"\s*\/?>/i, `<meta property="og:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta property="og:image:type" content="image/jpeg" />\n    <meta property="og:image:alt" content="${escapeHtml(sr.title)}" />`)
        .replace(/<meta name="twitter:image" content="[^"]*"\s*\/?>/i, `<meta name="twitter:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />`);
      
      if (sr.type) {
        html = html.replace(/<meta property="og:type" content="[^"]*"\s*\/?>/i, `<meta property="og:type" content="${escapeHtml(sr.type)}" />`);
      }

      let structuredDataHtml = '';
      if (sr.route === 'sobre') {
        const sobreBreadcrumbs = [
          { name: 'Início', url: baseUrl },
          { name: 'Sobre', url: `${baseUrl}sobre/` }
        ];
        const faqList = getAboutFaq({
          poemsCount: count || poems.length,
          collectionsCount: allCollections.filter(c => c.slug).length || 7
        });
        const sobreGraph = pageGraphSchema([
          profilePageSchema(authorAvatarUrl),
          breadcrumbSchema(sobreBreadcrumbs),
          faqPageSchema(faqList)
        ]);
        structuredDataHtml = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(sobreGraph)}</script>`;
      } else if (sr.route === 'colecoes') {
        const colecoesBreadcrumbs = [
          { name: 'Início', url: baseUrl },
          { name: 'Coleções', url: `${baseUrl}colecoes/` }
        ];
        const colecoesGraph = pageGraphSchema([
          collectionsListSchema(allCollections),
          breadcrumbSchema(colecoesBreadcrumbs)
        ]);
        structuredDataHtml = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(colecoesGraph)}</script>`;
      } else if (sr.route === 'arquivo') {
        const arquivoBreadcrumbs = [
          { name: 'Início', url: baseUrl },
          { name: 'Arquivo e Linha do Tempo', url: `${baseUrl}arquivo/` }
        ];
        const arquivoGraph = pageGraphSchema([
          archivePageSchema(sortedPoemsDesc),
          breadcrumbSchema(arquivoBreadcrumbs)
        ]);
        structuredDataHtml = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(arquivoGraph)}</script>`;
      }

      if (structuredDataHtml) {
        html = html.replace(/<\/head>/i, `${structuredDataHtml}\n</head>`);
      }

      html = setRobotsMeta(html, sr.robots || 'index, follow');

      // RF04 & CA04: Pre-renderizar DOM estático completo da página /sobre/
      if (sr.route === 'sobre') {
        const renderedAboutMarkup = renderAboutMarkup({
          avatarUrl: authorAvatarUrl,
          bioText: authorBioText,
          poemsCount: count || poems.length,
          collectionsCount: allCollections.filter(c => c.slug).length,
          baseUrl: '/'
        });
        const aboutShell = renderBaseLayout({
          mainContent: renderedAboutMarkup,
          dataPrerendered: '/sobre'
        });
        html = html.replace(
          /<div id="app"><\/div>/i,
          `<div id="app">${aboutShell}</div>`
        );
      } else if (sr.route === 'colecoes') {
        // RF03 & CA03: Pre-renderizar DOM estático completo da página /colecoes/
        const renderedCollectionsMarkup = renderCollectionsPageMarkup({
          collections: collectionsWithCounts,
          poems: sortedPoemsDesc,
          sentiments: qualifyingSentiments.map(s => ({ slug: s.slug, name: s.name, count: s.poems.length })),
          baseUrl: '/'
        });
        const collectionsShell = renderBaseLayout({
          mainContent: renderedCollectionsMarkup,
          dataPrerendered: '/colecoes'
        });
        html = html.replace(
          /<div id="app"><\/div>/i,
          `<div id="app">${collectionsShell}</div>`
        );
      } else if (sr.route === 'arquivo') {
        const renderedArchiveMarkup = renderArchiveMarkup({
          poems: sortedPoemsDesc,
          sortOrder: 'desc',
          baseUrl: '/'
        });
        const archiveShell = renderBaseLayout({
          mainContent: renderedArchiveMarkup,
          dataPrerendered: '/arquivo'
        });
        html = html.replace(
          /<div id="app"><\/div>/i,
          `<div id="app">${archiveShell}</div>`
        );
      }

      fs.writeFileSync(path.join(targetDir, 'index.html'), html, 'utf-8');
    }

    // RF05 & CA05: Redirecionar /info/ para /sobre/
    const infoDir = path.join(distDir, 'info');
    if (!fs.existsSync(infoDir)) {
      fs.mkdirSync(infoDir, { recursive: true });
    }
    const infoRedirectHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="refresh" content="0; url=${baseUrl}sobre/">
  <link rel="canonical" href="${baseUrl}sobre/">
  <title>Redirecionando...</title>
  <script>window.location.replace('/sobre/');</script>
</head>
<body>
  <p>Redirecionando para <a href="/sobre/">/sobre/</a>...</p>
</body>
</html>
`;
    fs.writeFileSync(path.join(infoDir, 'index.html'), infoRedirectHtml, 'utf-8');

    // Pre-render collection routes
    try {
      for (const col of allCollections) {
        if (col.slug) {
          const colDir = path.join(distDir, 'colecao', col.slug);
          if (!fs.existsSync(colDir)) {
            fs.mkdirSync(colDir, { recursive: true });
          }
          const title = `${col.name} — Coleção de Poemas`;
          const desc = col.description || `Poemas da coleção ${col.name}.`;
          const colUrl = `${baseUrl}colecao/${col.slug}/`;
          
          const generatedOgPath = await generateCollectionOgImage(col);
          const ogImage = generatedOgPath.startsWith('http') ? generatedOgPath : `${baseUrl.replace(/\/$/, '')}${generatedOgPath}`;

          const associatedRelations = colToPoemsMap.get(col.id) || [];
          const relSet = new Set(associatedRelations.map(r => r.poem_id));
          const matchedPoems = poems.filter(p => relSet.has(p.id) || (p.collection_slugs && p.collection_slugs.includes(col.slug)));
          const colPoems = sortPoemsByCollectionRelations(matchedPoems, associatedRelations);
          const colBreadcrumbs = [
            { name: 'Início', url: baseUrl },
            { name: 'Coleções', url: `${baseUrl}colecoes/` },
            { name: col.name, url: colUrl }
          ];

          const colLd = collectionSchema(col, colPoems);
          const breadcrumbLd = breadcrumbSchema(colBreadcrumbs);
          const colGraph = pageGraphSchema([colLd, breadcrumbLd]);
          const structuredDataHtml = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(colGraph)}</script>`;

          const colOgImageType = /\.png(?:[?#]|$)/i.test(ogImage) ? 'image/png' : 'image/jpeg';
          let html = removeJsonLdScripts(originalHtml)
            .replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(title)}</title>`)
            .replace(/<link rel="canonical" href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${colUrl}" />`)
            .replace(/<meta name="description" content="[^"]*"\s*\/?>/i, `<meta name="description" content="${metaDescAttr(desc)}" />`)
            .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${escapeHtml(title)}" />`)
            .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${metaDescAttr(desc)}" />`)
            .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/i, `<meta property="og:url" content="${colUrl}" />`)
            .replace(OG_IMAGE_EXTRAS_RE, '')
            .replace(/<meta property="og:image" content="[^"]*"\s*\/?>/i, `<meta property="og:image" content="${ogImage}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta property="og:image:type" content="${colOgImageType}" />\n    <meta property="og:image:alt" content="${escapeHtml(title)}" />`)
            .replace(/<meta name="twitter:title" content="[^"]*"\s*\/?>/i, `<meta name="twitter:title" content="${escapeHtml(title)}" />`)
            .replace(/<meta name="twitter:description" content="[^"]*"\s*\/?>/i, `<meta name="twitter:description" content="${metaDescAttr(desc)}" />`)
            .replace(/<meta name="twitter:image" content="[^"]*"\s*\/?>/i, `<meta name="twitter:image" content="${ogImage}" />`);

          html = setRobotsMeta(html, 'index, follow');
          html = html.replace(/<\/head>/i, `${structuredDataHtml}\n</head>`);

          const colMarkup = renderCollectionMarkup({
            col,
            poemsList: colPoems,
            baseUrl: '/'
          });
          const colShell = renderBaseLayout({
            mainContent: colMarkup,
            dataPrerendered: `/colecao/${col.slug}`
          });
          html = html.replace(/<div id="app"><\/div>/i, `<div id="app">${colShell}</div>`);

          fs.writeFileSync(path.join(colDir, 'index.html'), html, 'utf-8');
        }
      }
      console.log(`Generated static HTML for ${allCollections.length} collections.`);
    } catch (e) {
      console.warn('Could not prerender collection routes:', e.message);
    }

    // Pre-render sentiment routes and /sentimentos/ hub (RF04, RF07, RF08, RF09, CA01, CA02, CA05, CA06)
    console.log('Generating pre-rendered content for sentiments and tag redirects...');

    // 1. Render /sentimentos/ hub
    try {
      const sentimentosDir = path.join(distDir, 'sentimentos');
      if (!fs.existsSync(sentimentosDir)) {
        fs.mkdirSync(sentimentosDir, { recursive: true });
      }
      const hubTitle = 'Poemas por Sentimento — Natanael Fernando Gatti Brentano';
      const hubDesc = 'Navegue pelos poemas organizados por sentimentos e temas, descobrindo versos sobre amor, saudade, efêmero e vida.';
      const hubUrl = `${baseUrl}sentimentos/`;
      const hubBreadcrumbs = [
        { name: 'Início', url: baseUrl },
        { name: 'Sentimentos', url: hubUrl }
      ];
      const hubStructuredData = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(pageGraphSchema([sentimentsListSchema(qualifyingSentiments), breadcrumbSchema(hubBreadcrumbs)]))}</script>`;

      const hubMainMarkup = `
      <section class="sentiments-page fade-in">
        <header class="page-header" style="margin-bottom: var(--space-2xl);">
          ${renderBreadcrumbsHtml(hubBreadcrumbs)}
          <h1 class="page-title" style="font-family: var(--font-display); font-size: clamp(2rem, 4vw, 2.75rem); margin-bottom: 0.75rem;">Poemas por Sentimento</h1>
          <p class="page-description" style="color: var(--text-muted); font-size: 1.05rem; max-width: 650px; line-height: 1.6;">
            Navegue pelos poemas organizados por sentimentos e temas. Cada página reúne versos que exploram uma emoção, reflexão ou estado de espírito.
          </p>
        </header>

        <div class="sentiments-grid" style="display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 1rem;">
          ${qualifyingSentiments.map(s => `
            <a href="/sentimento/${escapeHtml(s.slug)}/" class="sentiment-card" data-link style="padding: 1.25rem; border: 1px solid var(--border-subtle); border-radius: 8px; text-decoration: none; display: flex; justify-content: space-between; align-items: center; transition: all 0.2s ease;">
              <span class="sentiment-name" style="font-weight: 500; font-family: var(--font-display); font-size: 1.1rem; color: var(--text-primary);">${escapeHtml(s.name)}</span>
              <span class="sentiment-badge" style="color: var(--accent); font-size: 0.85rem; background: var(--border-subtle); padding: 3px 10px; border-radius: 12px;">${s.poems.length} poemas</span>
            </a>
          `).join('')}
        </div>
      </section>
      `;

      const hubShell = renderBaseLayout({
        mainContent: hubMainMarkup,
        dataPrerendered: '/sentimentos'
      });

      let hubHtml = removeJsonLdScripts(originalHtml)
        .replace(/<div id="app"><\/div>/i, `<div id="app">${hubShell}</div>`)
        .replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(hubTitle)}</title>`)
        .replace(/<link rel="canonical" href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${hubUrl}" />`)
        .replace(/<meta name="description" content="[^"]*"\s*\/?>/i, `<meta name="description" content="${metaDescAttr(hubDesc)}" />`)
        .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${escapeHtml(hubTitle)}" />`)
        .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${metaDescAttr(hubDesc)}" />`)
        .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/i, `<meta property="og:url" content="${hubUrl}" />`)
        .replace(OG_IMAGE_EXTRAS_RE, '')
        .replace(/<meta property="og:image" content="[^"]*"\s*\/?>/i, `<meta property="og:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta property="og:image:type" content="image/jpeg" />\n    <meta property="og:image:alt" content="${escapeHtml(hubTitle)}" />`)
        .replace(/<meta name="twitter:title" content="[^"]*"\s*\/?>/i, `<meta name="twitter:title" content="${escapeHtml(hubTitle)}" />`)
        .replace(/<meta name="twitter:description" content="[^"]*"\s*\/?>/i, `<meta name="twitter:description" content="${metaDescAttr(hubDesc)}" />`)
        .replace(/<meta name="twitter:image" content="[^"]*"\s*\/?>/i, `<meta name="twitter:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />`);

      hubHtml = setRobotsMeta(hubHtml, 'index, follow');
      hubHtml = hubHtml.replace(/<\/head>/i, `${hubStructuredData}\n</head>`);
      fs.writeFileSync(path.join(sentimentosDir, 'index.html'), hubHtml, 'utf-8');
      console.log('Generated static HTML for /sentimentos/');
    } catch (e) {
      console.warn('Could not prerender /sentimentos/ hub:', e.message);
    }

    // 2. Render each /sentimento/<slug>/ page and /tag/<slug>/ redirect
    try {
      for (const s of allSentiments) {
        const sentDir = path.join(distDir, 'sentimento', s.slug);
        if (!fs.existsSync(sentDir)) {
          fs.mkdirSync(sentDir, { recursive: true });
        }

        const isIndexable = s.poems.length >= 3;
        const pageTitle = `Poemas sobre ${s.name} — Natanael Fernando Gatti Brentano`;
        const introText = getSentimentIntro(s.name, s.slug);
        const count = s.poems.length;
        const countSuffix = count === 1 ? '1 poema' : `${count} poemas`;
        const metaDescription = `${countSuffix} sobre ${s.name.toLowerCase()}. ${introText}`.slice(0, 160);
        const sentUrl = `${baseUrl}sentimento/${s.slug}/`;

        // Calculate related sentiments
        const relatedCounts = {};
        s.poems.forEach(p => {
          (p.tags || []).forEach(t => {
            const relSlug = slugifyTag(t);
            if (relSlug && relSlug !== s.slug) {
              if (!relatedCounts[relSlug]) {
                relatedCounts[relSlug] = {
                  slug: relSlug,
                  name: getSentimentName(relSlug, formatTag(t)),
                  count: 0
                };
              }
              relatedCounts[relSlug].count += 1;
            }
          });
        });
        const relatedList = Object.values(relatedCounts)
          .sort((a, b) => b.count - a.count)
          .slice(0, 6);

        const relatedHtml = relatedList.length > 0 ? `
          <div class="sentiment-related" style="margin: 1.5rem 0 2rem 0;">
            <span class="filter-label" style="display: block; margin-bottom: 0.5rem; font-size: 0.85rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 1px;">Sentimentos relacionados:</span>
            <div class="related-sentiment-chips" style="display: flex; flex-wrap: wrap; gap: 0.5rem;">
              ${relatedList.map(r => `
                <a href="/sentimento/${escapeHtml(r.slug)}/" class="filter-chip" data-link>
                  ${escapeHtml(r.name)} <span class="chip-count" style="opacity: 0.6; font-size: 0.85em;">(${r.count})</span>
                </a>
              `).join('')}
            </div>
          </div>
        ` : '';

        const sortedPoems = [...s.poems].sort((a, b) => new Date(b.published_at).getTime() - new Date(a.published_at).getTime());

        const breadcrumbItems = [
          { name: 'Início', url: baseUrl },
          { name: 'Sentimentos', url: `${baseUrl}sentimentos/` },
          { name: s.name, url: sentUrl }
        ];

        const sentMainMarkup = `
        <section class="collection-detail sentiment-detail fade-in">
          <header class="collection-header">
            ${renderBreadcrumbsHtml(breadcrumbItems)}
            <a href="/sentimentos/" class="back-link" data-link>← Ver todos os sentimentos</a>
            <h1 class="collection-title">Poemas sobre ${escapeHtml(s.name)}</h1>
            <p class="collection-meta" style="color: var(--text-muted); margin-top: 0.5rem; font-size: 0.9rem;">
              ${count} poema${count !== 1 ? 's' : ''}
            </p>
            <p class="collection-desc-large" style="margin-top: 1rem;">${escapeHtml(introText)}</p>
            ${relatedHtml}
          </header>

          <div class="poems-list">
            ${sortedPoems.map(poem => {
              const year = new Date(poem.published_at).getFullYear();
              const excerpt = getPoemRowExcerpt(poem, 140);
              const hasAudio = Boolean(poem.audio_url && String(poem.audio_url).trim());
              const audioBadge = hasAudio ? ' <span class="audio-badge" aria-label="Com narração em áudio" title="Com narração em áudio">🔊</span>' : '';
              return `
                <article class="poem-row">
                  <a href="/poema/${escapeHtml(poem.slug)}/" class="poem-row-link" data-poem-slug="${escapeHtml(poem.slug)}" data-link>
                    <div class="poem-row-main" style="flex: 1; min-width: 0;">
                      <h3 class="poem-row-title">${escapeHtml(poem.title)}${audioBadge}</h3>
                      ${excerpt ? `<p class="poem-row-excerpt" style="color: var(--text-secondary); font-size: 0.9rem; margin: 0.25rem 0 0 0; line-height: 1.5;">${escapeHtml(excerpt)}</p>` : ''}
                    </div>
                    <span class="poem-row-year">${year}</span>
                  </a>
                </article>
              `;
            }).join('')}
          </div>
        </section>
        `;

        const sentShell = renderBaseLayout({
          mainContent: sentMainMarkup,
          dataPrerendered: `/sentimento/${s.slug}`
        });

        let sentHtml = removeJsonLdScripts(originalHtml)
          .replace(/<div id="app"><\/div>/i, `<div id="app">${sentShell}</div>`)
          .replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(pageTitle)}</title>`)
          .replace(/<link rel="canonical" href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${sentUrl}" />`)
          .replace(/<meta name="description" content="[^"]*"\s*\/?>/i, `<meta name="description" content="${metaDescAttr(metaDescription)}" />`)
          .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${escapeHtml(pageTitle)}" />`)
          .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${metaDescAttr(metaDescription)}" />`)
          .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/i, `<meta property="og:url" content="${sentUrl}" />`)
          .replace(OG_IMAGE_EXTRAS_RE, '')
        .replace(/<meta property="og:image" content="[^"]*"\s*\/?>/i, `<meta property="og:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta property="og:image:type" content="image/jpeg" />\n    <meta property="og:image:alt" content="${escapeHtml(pageTitle)}" />`)
          .replace(/<meta name="twitter:title" content="[^"]*"\s*\/?>/i, `<meta name="twitter:title" content="${escapeHtml(pageTitle)}" />`)
          .replace(/<meta name="twitter:description" content="[^"]*"\s*\/?>/i, `<meta name="twitter:description" content="${metaDescAttr(metaDescription)}" />`)
          .replace(/<meta name="twitter:image" content="[^"]*"\s*\/?>/i, `<meta name="twitter:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />`);

        if (isIndexable) {
          sentHtml = setRobotsMeta(sentHtml, 'index, follow');
          const sentStructuredData = `\n    <script type="application/ld+json" data-seo="true">${serializeJsonLd(pageGraphSchema([sentimentSchema(s.name, s.slug, sortedPoems, introText), breadcrumbSchema(breadcrumbItems)]))}</script>`;
          sentHtml = sentHtml.replace(/<\/head>/i, `${sentStructuredData}\n</head>`);
        } else {
          // RF07 & CA02 & CT02: < 3 poemas recebe noindex, follow
          sentHtml = setRobotsMeta(sentHtml, 'noindex, follow');
        }

        fs.writeFileSync(path.join(sentDir, 'index.html'), sentHtml, 'utf-8');

        // RF09: Redirecionar /tag/<slug> para /sentimento/<slug>/ gerando dist/tag/<slug>/index.html
        const tagDir = path.join(distDir, 'tag', s.slug);
        if (!fs.existsSync(tagDir)) {
          fs.mkdirSync(tagDir, { recursive: true });
        }
        const tagRedirectHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Redirecionando...</title>
  <link rel="canonical" href="${sentUrl}">
  <meta http-equiv="refresh" content="0; url=${sentUrl}">
</head>
<body>
  <p>Redirecionando para <a href="${sentUrl}">${sentUrl}</a>...</p>
</body>
</html>`;
        fs.writeFileSync(path.join(tagDir, 'index.html'), tagRedirectHtml, 'utf-8');
      }
      console.log(`Generated static HTML for ${allSentiments.length} sentiments (${qualifyingSentiments.length} indexable) and tag redirects.`);
    } catch (e) {
      console.warn('Could not prerender sentiment routes:', e.message);
    }


    // Pre-render home page in dist/index.html (RF05)
    console.log('Generating pre-rendered content for home page (dist/index.html)...');
    const podPoem = getPoemOfDay(poems);
    const homeMainMarkup = renderHomeMarkup({ poems: sortedPoemsDesc, podPoem, allCollections, qualifyingSentiments, mostReadPoems });
    const homeShell = renderBaseLayout({
      mainContent: homeMainMarkup,
      dataPrerendered: '/'
    });

    fs.writeFileSync(
      path.join(distDir, 'most-read.json'),
      JSON.stringify({ poems: mostReadPoems, updated_at: new Date().toISOString() }),
      'utf-8'
    );

    const homeDesc = 'Poemas e poesia contemporânea de Natanael Fernando Gatti Brentano. Uma coleção de versos originais em português sobre amor, tempo, efêmero e o cotidiano.';
    let homeHtml = originalHtml
      .replace(/<div id="app"><\/div>/i, `<div id="app">${homeShell}</div>`)
      .replace(/<title>[^<]*<\/title>/i, `<title>Poemas Brasileiros — Natanael Fernando Gatti Brentano</title>`)
      .replace(/<link rel="canonical" href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${baseUrl}" />`)
      .replace(/<meta name="description" content="[^"]*"\s*\/?>/i, `<meta name="description" content="${metaDescAttr(homeDesc)}" />`)
      .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="Poemas Brasileiros — Natanael Fernando Gatti Brentano" />`)
      .replace(/<meta property="og:description" content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${metaDescAttr(homeDesc)}" />`)
      .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/i, `<meta property="og:url" content="${baseUrl}" />`)
      .replace(OG_IMAGE_EXTRAS_RE, '')
        .replace(/<meta property="og:image" content="[^"]*"\s*\/?>/i, `<meta property="og:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />\n    <meta property="og:image:width" content="1200" />\n    <meta property="og:image:height" content="630" />\n    <meta property="og:image:type" content="image/jpeg" />\n    <meta property="og:image:alt" content="Poemas Brasileiros — Natanael Fernando Gatti Brentano" />`)
      .replace(/<meta name="twitter:title" content="[^"]*"\s*\/?>/i, `<meta name="twitter:title" content="Poemas Brasileiros — Natanael Fernando Gatti Brentano" />`)
      .replace(/<meta name="twitter:description" content="[^"]*"\s*\/?>/i, `<meta name="twitter:description" content="${metaDescAttr(homeDesc)}" />`)
      .replace(/<meta name="twitter:image" content="[^"]*"\s*\/?>/i, `<meta name="twitter:image" content="${baseUrl.replace(/\/$/, '')}${defaultOgImage}" />`);

    const homeGraph = pageGraphSchema();
    const homeLdTag = `<script type="application/ld+json" data-seo="true">${serializeJsonLd(homeGraph)}</script>`;
    const mostReadScriptTag = `<script type="application/json" id="__MOST_READ__">${JSON.stringify(mostReadPoems).replace(/</g, '\\u003c')}</script>`;
    homeHtml = setRobotsMeta(homeHtml, 'index, follow');
    homeHtml = removeJsonLdScripts(homeHtml).replace(/<\/head>/i, `  ${homeLdTag}\n  ${mostReadScriptTag}\n</head>`);

    fs.writeFileSync(templatePath, homeHtml, 'utf-8');
    console.log('Pre-rendered home page successfully generated at dist/index.html');

    // Generate legacy redirects (RF06 & RNF02)
    console.log('Generating legacy redirects...');
    const legacyRedirectsPath = path.resolve(process.cwd(), 'scripts/legacy-redirects.json');
    let legacyRedirects = {};
    if (fs.existsSync(legacyRedirectsPath)) {
      try {
        legacyRedirects = JSON.parse(fs.readFileSync(legacyRedirectsPath, 'utf-8'));
      } catch (err) {
        console.warn('Could not read legacy-redirects.json:', err.message);
      }
    }

    for (const [origin, destination] of Object.entries(legacyRedirects)) {
      if (origin.startsWith('/') && !origin.includes('?')) {
        const cleanOrigin = origin.replace(/^\/|\/$/g, '');
        const cleanDest = destination.replace(/^\/|\/$/g, '');
        if (cleanOrigin && cleanOrigin !== cleanDest) {
          const targetDir = path.join(distDir, cleanOrigin);
          if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
          }
          const fullDest = destination.startsWith('http') 
            ? destination 
            : (destination.endsWith('/') ? `${baseUrl}${cleanDest}/` : `${baseUrl}${cleanDest}`);
          const redirectHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <title>Redirecionando...</title>
  <link rel="canonical" href="${fullDest}">
  <meta http-equiv="refresh" content="0; url=${destination}">
</head>
<body>
  <p>Redirecionando para <a href="${destination}">${destination}</a>...</p>
</body>
</html>`;
          fs.writeFileSync(path.join(targetDir, 'index.html'), redirectHtml, 'utf-8');
        }
      }
    }

    // Generate dist/routes.json and inject into dist/404.html (RF05)
    console.log('Generating dist/routes.json and updating dist/404.html...');
    const knownRoutes = [
      '/',
      ...staticRoutes.map(sr => `/${sr.route}`),
      '/sentimentos',
      ...allSentiments.map(s => `/sentimento/${s.slug}`),
      '/aleatorio',
      ...poems.map(p => `/poema/${p.slug}`),
      ...allCollections.filter(c => c.slug).map(c => `/colecao/${c.slug}`)
    ];

    fs.writeFileSync(path.join(distDir, 'routes.json'), JSON.stringify(knownRoutes, null, 2), 'utf-8');

    const dist404Path = path.join(distDir, '404.html');
    if (fs.existsSync(dist404Path)) {
      let html404 = fs.readFileSync(dist404Path, 'utf-8');
      const injection = `<script id="__ROUTES__">window.__KNOWN_ROUTES__ = ${JSON.stringify(knownRoutes)}; window.__LEGACY_REDIRECTS__ = ${JSON.stringify(legacyRedirects)};</script>`;
      if (html404.includes('id="__ROUTES__"')) {
        html404 = html404.replace(/<script id="__ROUTES__">[\s\S]*?<\/script>/i, injection);
      } else {
        html404 = html404.replace(/<\/head>/i, `  ${injection}\n</head>`);
      }
      fs.writeFileSync(dist404Path, html404, 'utf-8');
    }

    // Automated Sitemap Noindex Audit (RNF01 & CA06)
    console.log('Running sitemap noindex audit...');
    const sitemapPath = path.join(distDir, 'sitemap.xml');
    if (fs.existsSync(sitemapPath)) {
      const sitemapContent = fs.readFileSync(sitemapPath, 'utf-8');
      let locMatches = [];
      if (sitemapContent.includes('<sitemapindex')) {
        const subSitemaps = [...sitemapContent.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
        for (const subUrl of subSitemaps) {
          const fileName = path.basename(subUrl);
          const subFilePath = path.join(distDir, fileName);
          if (fs.existsSync(subFilePath)) {
            const subContent = fs.readFileSync(subFilePath, 'utf-8');
            const subUrls = [...subContent.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
            locMatches.push(...subUrls);
          }
        }
      } else {
        locMatches = [...sitemapContent.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
      }
      const privateRoutes = ['/admin', '/login', '/unsubscribe', '/cancelar-inscricao', '/confirmar-inscricao', '/confirm-subscription'];

      for (const loc of locMatches) {
        // Guard 1: Ensure no private routes in sitemap
        for (const priv of privateRoutes) {
          if (loc.endsWith(priv) || loc.includes(`${priv}/`)) {
            throw new Error(`[BUILD AUDIT FAILED] Sitemap contains forbidden private route: ${loc}`);
          }
        }

        // Guard 2: Ensure no sitemap URL contains 'noindex'
        const cleanBaseUrl = baseUrl.replace(/\/$/, '');
        const relativePath = loc.replace(cleanBaseUrl, '').replace(/^\/|\/$/g, '');
        const targetHtmlPath = relativePath 
          ? path.join(distDir, relativePath, 'index.html') 
          : path.join(distDir, 'index.html');

        if (fs.existsSync(targetHtmlPath)) {
          const fileContent = fs.readFileSync(targetHtmlPath, 'utf-8');
          if (/<meta[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(fileContent)) {
            throw new Error(`[BUILD AUDIT FAILED] Sitemap URL "${loc}" contains 'noindex' in ${targetHtmlPath}! Build aborted to prevent deindexing valid content.`);
          }
        }
      }
      console.log(`✓ Sitemap audit passed: ${locMatches.length} URLs verified, none contain 'noindex'.`);
    }

    console.log('All static pages successfully pre-rendered!');
    process.exit(0);
  } catch (err) {
    console.error('Failed to pre-render:', err);
    process.exit(1);
  }
}

if (process.argv[1] && process.argv[1].endsWith('prerender.js')) {
  prerender();
}
