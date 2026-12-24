# [FEAT] Bloco "Continuar lendo" na Home

> **Status:** Em revisão · **Prioridade geral:** P2
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** mostrar na Home, para quem já leu algo neste aparelho, um atalho para retomar a leitura.
- **Problema e evidência:** o histórico local já existe (`src/utils/reading-history.js`, até 8 itens), mas só aparece na página de Favoritos. Quem volta ao site recomeça pela lista.
- **Impacto de não fazer:** baixo; perde-se uma chance de continuidade de leitura, sobretudo em coleções.
- **Para quem é destinado:** leitor anônimo recorrente.
- **História de usuário:** Como leitor que volta ao site, quero retomar de onde parei, para continuar sem procurar.
- **Como saberemos que deu certo:** em 1 toque, o leitor recorrente chega ao último poema ou ao próximo da coleção.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | Com histórico, exibir "Continuar lendo" com o último poema lido (título e link). | P0 | CA01 |
| RF02 | Se a leitura foi dentro de uma coleção, oferecer "Próximo da coleção". | P1 | CA02 |
| RF03 | Permitir dispensar o bloco. | P1 | CA03 |
| RF04 | Ignorar itens cujo poema não está mais publicado. | P0 | CA04 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | Só `localStorage`; nenhuma leitura extra no Firestore. | P0 | CA05 |
| RNF02 | Sem salto de layout perceptível (CLS) e sem conteúdo pessoal no HTML pré-renderizado. | P0 | CA05 |

### Dependências técnicas

- `src/pages/home.js`, `src/utils/reading-history.js` (acrescentar `collectionSlug` opcional), `src/utils/collection-order.js`. Fazer depois de `2026-12-23_fix-navegacao-spa-e-busca.md`.

### Recursos necessários

- N/A

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado que li "Mar", quando abro a Home, então vejo "Continuar lendo: Mar".
- [x] **CA02:** Dado que li o 2º poema de uma coleção, então há o atalho para o 3º; no último, o atalho não aparece.
- [x] **CA03:** Dado que dispensei o bloco, então ele só volta depois de uma nova leitura.
- [x] **CA04:** Dado um item despublicado no histórico, então ele não é exibido; sem histórico, não há bloco nem espaço vazio.
- [x] **CA05:** Dada a Home, então não há leitura adicional no Firestore e o histórico não aparece no HTML estático.

## O que a atividade não inclui

- Sincronizar entre aparelhos: motivo: exigiria login.
- Guardar a posição exata de rolagem: motivo: poemas são curtos.

### Considerado para o futuro (P2)

- Indicador de progresso por coleção.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | O bloco fica acima ou abaixo do "Poema do dia"? | design | Não | Sugestão: abaixo. |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Com histórico | unit | CA01 | Popular `localStorage` e renderizar | Bloco com link |
| CT02 | Coleção | unit | CA02 | Item com `collectionSlug` | Próximo correto |
| CT03 | Dispensar | unit | CA03 | Clicar em fechar e recarregar | Oculto |
| CT04 | Vazio/despublicado | unit | CA04 | Histórico vazio ou slug inexistente | Sem bloco |
| CT05 | Pré-render | integração | CA05 | Inspecionar `dist/index.html` | Sem histórico |

## URL Complementar

- Requisitos originais: proposta da auditoria de 2026-12-23.
- Discussões relacionadas: `SDD/DONE/2026-11-13_feat-cartao-por-estrofe-e-historico-leitura.md`.
- Issue / PR relacionado: N/A
