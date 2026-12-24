// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { searchOverlay } from './components/search-overlay.js';
import { curatedCollections } from './data/collections.js';

describe('filtro de coleção da busca (SDD 2026-12-23 integridade, RF04)', () => {
  const [first, second] = curatedCollections;

  const mount = () => {
    const overlay = document.createElement('div');
    overlay.innerHTML = '<select id="search-filter-collection"><option value="">Todas as coleções</option></select>';
    searchOverlay.overlay = overlay;
    searchOverlay.filters = { col: second.slug, sent: '', tam: '', audio: false };
    return overlay.querySelector('select');
  };

  afterEach(() => { searchOverlay.overlay = null; });

  it('aplica renomeação e ocultação do Firestore e mantém a seleção', () => {
    const select = mount();
    searchOverlay.populateCollectionFilter([
      { id: first.id, slug: first.slug, hidden: true },
      { id: second.id, slug: second.slug, name: 'Novo nome' }
    ]);

    const values = Array.from(select.options, o => o.value);
    expect(values).not.toContain(first.slug);
    expect(select.value).toBe(second.slug);
    expect(select.selectedOptions[0].textContent).toBe('Novo nome');
  });
});
