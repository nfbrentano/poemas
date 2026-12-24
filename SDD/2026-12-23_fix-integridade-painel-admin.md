# [FIX] Painel admin: não perder dados ao editar e mostrar números completos

> **Status:** Em revisão · **Prioridade geral:** P1
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** corrigir perdas silenciosas de dados no editor e nas coleções, e leituras truncadas ou sem limite.
- **Problema e evidência:**
  1. **Erro de carregamento pode apagar vínculos** (provável): `editor.js:39-53` ignora erros. Se `collections` falhar, gravar escreve `collection_slugs: []` e remove todos os vínculos; se o poema falhar, abre um formulário vazio com o ID real. Erros de `syncPoemCollections` também são ignorados (`:768`, `:865`).
  2. **Rascunho local sobrescrito ou incompleto**: digitar com o aviso de recuperação aberto grava por cima do rascunho; a restauração ignora `audio_url`; diferenças só de data, coleção ou áudio não são oferecidas; um rascunho antigo pode sobrepor versão mais nova (`editor.js:454-463, 537-615`; `editor-helpers.js:125-150`).
  3. **Poema novo vai para o início de coleção automática** e a converte em "manual": `editor-helpers.js:220-236` grava `order: 1` quando as demais relações têm `order: null`.
  4. **Renomear slug de coleção deixa o antigo nos poemas** (`collections.js:688-716`, `data.js:239-273`); em coleções curadas (`src/data/collections.js`) a antiga reaparece no site. Não há checagem de slug único.
  5. **Dados recentes somem**: `dashboard.js:20` (2500) e `list.js:14` (5000) leem `page_views` sem `orderBy`; acima do limite, os dias recentes aparecem zerados. `analytics.js:298-302` corta os totais de 90 dias sem avisar. `error_logs`, comentários e assinantes são lidos sem limite.
- **Impacto de não fazer:** perda de texto e vínculos, ordem editorial alterada, métricas erradas e custo crescente de leitura.
- **Para quem é destinado:** o autor/administrador.
- **História de usuário:** Como autor, quero editar sem medo de perder texto ou a organização das coleções.
- **Como saberemos que deu certo:** nenhum salvamento acontece com dados parcialmente carregados; métricas incluem sempre os dias mais recentes.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | Falha ao carregar poema, coleções ou vínculos exibe erro e bloqueia a gravação; erro de sincronização é reportado. | P0 | CA01 |
| RF02 | Autosave pausado enquanto o aviso de recuperação estiver aberto; comparar todos os campos; avisar se o servidor for mais novo. | P1 | CA02 |
| RF03 | Gravar `order: null` quando nenhuma relação irmã tiver ordem numérica. | P1 | CA03 |
| RF04 | Renomear slug migra os poemas; impedir slug duplicado; permitir ocultar/substituir coleção curada pelo Firestore. | P1 | CA04 |
| RF05 | Consultas de `page_views` com `orderBy('created_at','desc')`; totais via `getCountFromServer`; paginar erros, comentários e assinantes; avisar quando houver corte. | P1 | CA05 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | Abrir o dashboard não lê mais de 2.500 documentos de `page_views`. | P1 | CA05 |

### Dependências técnicas

- `src/pages/admin/*`, `src/pages/analytics.js`, `src/data/collections.js`, `firestore.indexes.json`.

### Recursos necessários

- N/A

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado que a leitura de coleções falha, quando o editor abre, então há mensagem de erro e o botão de gravar fica desabilitado.
- [x] **CA02:** Dado um rascunho local pendente, quando digito antes de escolher, então o rascunho não é sobrescrito.
- [x] **CA03:** Dada uma coleção em ordem automática, quando adiciono um poema, então ela continua automática.
- [x] **CA04:** Dada uma coleção renomeada, então nenhum poema mantém o slug antigo e o site mostra uma única coleção.
- [x] **CA05:** Dado mais de 2.500 registros em `page_views`, então o dashboard mostra os dias mais recentes e informa o corte.

### Como foi verificado (2026-12-24)

Testes automatizados com o Firestore simulado. **Não houve conferência no painel contra dados reais** (exige login de administrador).

| CA | Evidência |
|----|-----------|
| CA01 | `src/admin-integrity.test.js`: falha em poema, coleções ou vínculos mostra o erro, desabilita "Gravar" e não escreve; erro de sincronização é informado. |
| CA02 | Idem: digitar com o aviso aberto não altera o rascunho; restauração traz o áudio; aviso de servidor mais novo. |
| CA03 | Idem: `order: null` quando as relações irmãs não têm ordem numérica. |
| CA04 | `src/admin-integrity.test.js` e `src/admin-data-queries.test.js`: migração dos poemas, slug duplicado, curadoria sem duplicata, página pública do slug antigo e da coleção oculta. |
| CA05 | Idem: consulta `desc` com limite, aviso do corte no dashboard, na lista e nas estatísticas, e orçamento de leitura dos "mais lidos". |

## Comportamento implementado

- Se o poema, as coleções ou os vínculos não puderem ser lidos, o editor não grava nada até a página ser recarregada.
- Com o aviso de recuperação aberto, o autosave fica pausado e "Gravar" não apaga o rascunho: ele só sai com "Restaurar" seguido de gravação, ou com "Descartar".
- Renomear o slug troca o valor nos poemas (até 450 em uma única operação) e guarda o anterior em `previous_slugs`; o link antigo da coleção continua abrindo a coleção renomeada quando acessado pela SPA.
- "Ocultar do site" (campo `hidden`) retira a coleção, inclusive a da curadoria. Excluir uma coleção da curadoria faz a versão padrão reaparecer (o botão avisa).
- As páginas estáticas, o sitemap e o `llms.txt` refletem renomeação e ocultação no próximo build.
- Erros (200), comentários (100) e assinantes (200) são paginados. Nos erros, busca e filtros valem para os registros carregados; ações em lote e exportações continuam valendo para todos.
- O dashboard lê no máximo 2.500 documentos de `page_views`, somando o cálculo dos "mais lidos".

## Pendências fora do escopo desta entrega

- `src/components/search-overlay.js` usa `curatedCollections` diretamente: o filtro de coleções da busca ainda mostra o nome/slug antigo de uma curada renomeada ou oculta.
- `src/pages/poem.js` ainda pode exibir o aviso de série de uma coleção oculta à qual o poema pertença.

## O que a atividade não inclui

- Histórico de versões dos poemas no servidor: motivo: outra iniciativa.
- Escape de IDs no painel: motivo: está em `2026-12-23_fix-seguranca-escritas-anonimas.md`.

### Considerado para o futuro (P2)

- Agregados diários de visitas gravados por uma Cloud Function.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | Há coleções que já ficaram "manuais" sem intenção e precisam ser revertidas? | PO | Não | |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Falha de leitura | unit | CA01 | Mock de `listDocs` com erro | Gravação bloqueada |
| CT02 | Rascunho pendente | unit | CA02 | Disparar `input` com aviso aberto | Rascunho intacto |
| CT03 | Ordem automática | unit | CA03 | Relações com `order: null` | Nova também `null` |
| CT04 | Renomear slug | unit | CA04 | Renomear com 2 poemas | Slugs migrados |
| CT05 | Consulta ordenada | unit | CA05 | Inspecionar parâmetros | `desc` + limite + aviso |

## URL Complementar

- Requisitos originais: auditoria de 2026-12-23.
- Issue / PR relacionado: N/A
