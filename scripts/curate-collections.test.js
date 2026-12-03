import { describe, it, expect } from 'vitest';
import { planCollectionCurationSync } from './curate-collections.js';
import { curatedCollections } from '../src/data/collections.js';

describe('scripts/curate-collections — planCollectionCurationSync', () => {
  it('detecta coleções faltantes, cria vínculos em collection_poems e preenche collection_slugs nos poemas antigos', () => {
    const existingCollections = curatedCollections.filter(
      c => c.slug !== 'alma-e-autoconhecimento' && c.slug !== 'poesia-e-cotidiano'
    );

    const poems = [
      // Poema antigo já vinculado em collection_poems mas sem collection_slugs no doc
      { id: 'p-antigo-cp', slug: 'metamorfose-da-luz', title: 'Metamorfose da Luz' },
      // Poema órfão mapeado na curadoria temática para nova coleção
      { id: 'p-curado', slug: 'a-essencia-do-eu', title: 'A Essência do Eu' },
      // Poema recente já com collection_slugs e vínculo sincronizados
      {
        id: 'p-recente',
        slug: 'o-lugar-do-agora',
        title: 'O Lugar do Agora',
        collection_slugs: ['reflexoes-e-tempo']
      }
    ];

    const existingRelations = [
      { id: 'r1', collection_id: '75c966b1-bf90-464e-a6bd-fa00f1c6e81b', poem_id: 'p-antigo-cp' },
      { id: 'r2', collection_id: '347e4b3a-4412-4216-9c18-53b30f2e7341', poem_id: 'p-antigo-cp' },
      { id: 'r3', collection_id: '347e4b3a-4412-4216-9c18-53b30f2e7341', poem_id: 'p-recente' }
    ];

    const plan = planCollectionCurationSync({
      existingCollections,
      poems,
      existingRelations,
      curatedCols: curatedCollections,
      curationMap: { 'a-essencia-do-eu': 'alma-e-autoconhecimento' }
    });

    expect(plan.collectionsToCreate.map(c => c.slug)).toEqual([
      'alma-e-autoconhecimento',
      'poesia-e-cotidiano'
    ]);

    expect(plan.relationsToInsert).toEqual([
      {
        collection_id: 'col-alma-autoconhecimento',
        poem_id: 'p-curado',
        poem_slug: 'a-essencia-do-eu',
        col_slug: 'alma-e-autoconhecimento'
      }
    ]);

    expect(plan.poemsToUpdate).toEqual([
      {
        id: 'p-antigo-cp',
        slug: 'metamorfose-da-luz',
        title: 'Metamorfose da Luz',
        collection_slugs: ['amor-e-conexao', 'reflexoes-e-tempo']
      },
      {
        id: 'p-curado',
        slug: 'a-essencia-do-eu',
        title: 'A Essência do Eu',
        collection_slugs: ['alma-e-autoconhecimento']
      }
    ]);
  });

  it('é idempotente quando coleções, vínculos e collection_slugs já estão sincronizados', () => {
    const poems = [
      {
        id: 'p-1',
        slug: 'o-abraco',
        title: 'O Abraço',
        collection_slugs: ['amor-e-conexao']
      }
    ];
    const existingRelations = [
      { id: 'r1', collection_id: '75c966b1-bf90-464e-a6bd-fa00f1c6e81b', poem_id: 'p-1' }
    ];

    const plan = planCollectionCurationSync({
      existingCollections: curatedCollections,
      poems,
      existingRelations,
      curatedCols: curatedCollections,
      curationMap: { 'o-abraco': 'amor-e-conexao' }
    });

    expect(plan.collectionsToCreate).toEqual([]);
    expect(plan.relationsToInsert).toEqual([]);
    expect(plan.poemsToUpdate).toEqual([]);
    expect(plan.skippedRelations).toBe(1);
  });
});
