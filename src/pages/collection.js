import { db } from '../utils/firebase.js';
import { collection as firestoreCollection, query, where, getDocs } from 'firebase/firestore';
import { updateSEO, setNotFoundSEO } from '../utils/seo.js';
import { collectionSchema, breadcrumbSchema, SITE_URL } from '../utils/structured-data.js';
import { renderCollectionMarkup } from '../utils/collection-template.js';
import { getPublishedPoems } from '../utils/poems-store.js';
import { enrichCollectionsWithCurated, mergeRelationsWithCurated } from '../data/collections.js';
import { unwrapSafeHTML } from '../utils/html.js';
import { sortPoemsByCollectionRelations } from '../utils/collection-order.js';
import { navigateTo } from '../router.js';
import { printAnthology } from '../utils/print-anthology.js';
import { hydrateFavoriteBadges } from '../utils/favorites.js';

export const collection = {
  meta: {
    title: 'Coleção'
  },
  async render(container, params, { signal } = {}) {
    const slug = typeof params === 'object' ? params.slug : params;
    const isPrerendered = container.getAttribute('data-prerendered') === `/colecao/${slug}`;

    if (!isPrerendered) {
      container.innerHTML = `
        <section class="collection-detail fade-in">
          <header class="collection-header">
            <div class="skeleton" style="width: 150px; height: 20px; margin-bottom: 1rem;"></div>
            <div class="skeleton" style="width: 60%; max-width: 400px; height: 40px; margin-bottom: 1rem;"></div>
            <div class="skeleton" style="width: 80%; height: 20px;"></div>
          </header>
          <div class="poems-list">
            <div class="skeleton-row" style="height: 60px; margin-bottom: 1rem; border-radius: 4px;"></div>
            <div class="skeleton-row" style="height: 60px; margin-bottom: 1rem; border-radius: 4px;"></div>
            <div class="skeleton-row" style="height: 60px; margin-bottom: 1rem; border-radius: 4px;"></div>
          </div>
        </section>
      `;
    }

    let col = null;
    let error = null;
    let poemsList = [];
    let isHidden = false;

    try {
      let colDoc = null;
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (!isOffline) {
        try {
          const q = query(firestoreCollection(db, 'collections'), where('slug', '==', slug));
          const snapshot = await getDocs(q);
          colDoc = !snapshot.empty ? snapshot.docs[0] : null;
        } catch (colErr) {
          console.warn('[Collection] Erro ou offline ao consultar Firestore, usando acervo local:', colErr);
        }
      }
      let colData = colDoc ? { id: colDoc.id, ...colDoc.data() } : null;

      if (colData?.hidden) {
        isHidden = true;
        colData = null;
      } else if (!colData) {
        // Coleção renomeada ou curada: decidir com todas as coleções do Firestore à vista
        let docs = [];
        if (!isOffline) {
          try {
            const all = await getDocs(firestoreCollection(db, 'collections'));
            docs = all.docs.map(d => ({ id: d.id, ...d.data() }));
          } catch (colErr) {
            console.warn('[Collection] Não foi possível listar as coleções, usando a curadoria local:', colErr);
          }
        }
        const enriched = enrichCollectionsWithCurated(docs);
        colData = enriched.find(c => c.slug === slug)
          || enriched.find(c => c.previous_slugs?.includes(slug))
          || null;
      }

      if (colData) {
        col = colData;
        
        // Busca relações e poemas publicados simultaneamente
        let rawCp = [];
        let allPublished = [];
        if (!isOffline) {
          const cpQ = query(firestoreCollection(db, 'collection_poems'), where('collection_id', '==', col.id));
          const [cpSnap, fetched] = await Promise.all([
            Promise.resolve().then(() => getDocs(cpQ)).catch(() => ({ docs: [], forEach: () => {} })),
            getPublishedPoems()
          ]);
          allPublished = fetched;
          if (cpSnap && typeof cpSnap.forEach === 'function') {
            cpSnap.forEach(d => {
              const data = d.data ? d.data() : d;
              if (data) {
                rawCp.push({ collection_id: col.id, ...data });
              }
            });
          }
        } else {
          allPublished = await getPublishedPoems();
        }
        const mergedRelations = mergeRelationsWithCurated(rawCp, allPublished, [col]);
        const relationPoemIds = new Set(mergedRelations.map(r => r.poem_id));

        // Filtra poemas vinculados à coleção por relação ou por collection_slugs
        const matched = allPublished.filter(
          p => relationPoemIds.has(p.id) || (Array.isArray(p.collection_slugs) && p.collection_slugs.includes(col.slug))
        );

        // Ordenação poética: respeita 'order' manual se definido, senão ordenação cronológica
        poemsList = sortPoemsByCollectionRelations(matched, mergedRelations);
      } else {
        error = new Error('Not found');
      }
    } catch(e) {
      error = e;
    }
    if (signal?.aborted) return;

    if (error || !col) {
      if (isPrerendered) {
        container.removeAttribute('data-prerendered');
        // Coleção ocultada depois do último build: não manter a página antiga
        if (!isHidden) {
          hydrateFavoriteBadges(container);
          return;
        }
      }
      setNotFoundSEO();
      container.innerHTML = unwrapSafeHTML(`
        <div class="not-found-page fade-in">
          <p class="not-found-label">404</p>
          <h2 class="not-found-title">Página não encontrada</h2>
          <p class="not-found-desc">A coleção que você procura não existe ou foi removida.</p>
          <a href="${import.meta.env.BASE_URL}colecoes/" data-link class="not-found-link">← Voltar para coleções</a>
        </div>
      `);
      return;
    }
    
    // Atualizar SEO e título da página (RF01)
    const finalTitle = col.name;
    const finalDesc = col.description || 'Coleção de poemas.';
    const canonicalColUrl = `${SITE_URL}/colecao/${col.slug}/`;
    const breadcrumbItems = [
      { name: 'Início', url: `${SITE_URL}/` },
      { name: 'Coleções', url: `${SITE_URL}/colecoes/` },
      { name: col.name, url: canonicalColUrl }
    ];

    updateSEO({
      title: finalTitle,
      description: finalDesc,
      url: canonicalColUrl,
      type: 'website',
      structuredData: [
        collectionSchema(col, poemsList),
        breadcrumbSchema(breadcrumbItems)
      ]
    });
    
    collection.meta.title = finalTitle;
    document.title = `${finalTitle} — Natanael Fernando Gatti Brentano`;

    if (isPrerendered) {
      container.removeAttribute('data-prerendered');
      if (poemsList.length > 0 && !container.querySelector('#start-collection-reading-btn')) {
        container.innerHTML = unwrapSafeHTML(renderCollectionMarkup({
          col,
          poemsList,
          baseUrl: import.meta.env.BASE_URL
        }));
      } else {
        hydrateFavoriteBadges(container);
      }
    } else {
      container.innerHTML = unwrapSafeHTML(renderCollectionMarkup({
        col,
        poemsList,
        baseUrl: import.meta.env.BASE_URL
      }));
    }

    const baseUrl = import.meta.env.BASE_URL;

    // Botão "Começar leitura" em modo coleção (RF03, CA04)
    const startBtn = container.querySelector('#start-collection-reading-btn');
    if (startBtn && poemsList.length > 0) {
      startBtn.addEventListener('click', (e) => {
        e.preventDefault();
        navigateTo(`${baseUrl}poema/${poemsList[0].slug}/?colecao=${encodeURIComponent(col.slug)}`);
      });
    }

    // Preserva contexto ?colecao= nos cliques diretos de cada poema da lista (RF01, CA01)
    container.querySelectorAll('.poem-row-link[data-collection-slug]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const poemSlug = link.dataset.poemSlug;
        const colSlug = link.dataset.collectionSlug || col.slug;
        if (poemSlug) {
          navigateTo(`${baseUrl}poema/${poemSlug}/?colecao=${encodeURIComponent(colSlug)}`);
        }
      });
    });

    // Botão "Imprimir / Salvar PDF da Coleção" (RF03, RF04, CA05)
    const printBtn = container.querySelector('#print-collection-btn');
    if (printBtn) {
      printBtn.addEventListener('click', () => {
        printAnthology({
          title: col.name,
          subtitle: col.description || '',
          poems: poemsList
        });
      });
    }
  }
};

export default collection;
