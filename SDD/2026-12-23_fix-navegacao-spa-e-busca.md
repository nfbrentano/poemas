# [FIX] Navegação da SPA: resultado de busca, histórico, renderizações atrasadas e atalhos

> **Status:** Em revisão · **Prioridade geral:** P0
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** corrigir falhas de navegação no site público.
- **Problema e evidência** ("navegador" = app real em Chromium com Firebase simulado):
  1. **Clicar num resultado da busca não abre o poema** (navegador). `search-overlay.js:414-420` chama `close()`, que faz `history.back()` assíncrono (`:713-716`), e logo `navigateTo()`; o `back` vence e volta à tela anterior.
  2. **Todo `popstate` re-renderiza a página** (navegador), `router.js:425-428`: fechar a busca interrompe a narração e perde a rolagem; o link "Ir para o conteúdo" recria a página; os anos em `/arquivo` não rolam até o alvo.
  3. **Renderizações lentas sobrescrevem a página atual** (teste com o router real): sem identificador de navegação (`router.js:122-125, 199-206`), o poema aparece sob outra URL, comentários de um poema podem cair em outro e listeners vazam.
  4. **Título da aba vira "Poema — ..."** (navegador): `router.js:216-224` sobrescreve o título definido pela página, porque ele não contém "Poema".
  5. **Botão Voltar preso** em `/aleatorio` (navegador) e nos redirecionamentos (`/tag/x`, `/info`, `?p=`, URLs antigas): `router.js:59-111`, `navigation.js:54`.
  6. **Arrastar o controle de narração ou de tamanho troca de poema** (toque simulado), `poem.js:1046-1063`.
  7. **Cmd/Alt + seta também troca de poema** (navegador), `poem.js:976-992`.
  8. **Resultados da busca não são alcançáveis por teclado**: são `div`s só com `click` (`search-overlay.js:402-420`); o overlay não tem papel de diálogo nem contenção de foco.
  9. **A transição de visualização congela a tela** enquanto os dados carregam (provável, `router.js:388-401`).
- **Impacto de não fazer:** a busca, caminho principal de descoberta, não funciona no fluxo comum.
- **Para quem é destinado:** leitores, em celular e desktop, inclusive com teclado ou leitor de tela.
- **História de usuário:** Como leitor, quero buscar, abrir e voltar sem perder meu lugar.
- **Como saberemos que deu certo:** os cenários acima cobertos por testes e verificados no navegador.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | Fechar a busca para navegar não chama `history.back()`; substitui a entrada `searchOpen`. | P0 | CA01 |
| RF02 | `popstate` não re-renderiza se caminho e query forem iguais aos da última rota renderizada. | P0 | CA02 |
| RF03 | Cada renderização tem um token/`AbortSignal`, verificado após cada `await`; a anterior não escreve no DOM nem registra listeners. | P0 | CA03 |
| RF04 | O título da aba é o título do poema (e o da página 404). | P0 | CA04 |
| RF05 | Redirecionamentos, inclusive o aleatório vindo de rota, usam `replaceState`. | P1 | CA05 |
| RF06 | Gestos e setas são ignorados em `input`, `select`, sliders, folhas/modais e com `meta`/`ctrl`/`alt`. | P1 | CA06 |
| RF07 | Resultados viram `<a href data-link>`; overlay com `role="dialog"` e foco contido. | P1 | CA07 |
| RF08 | Carregar dados fora da transição e animar só a troca do DOM. | P2 | CA08 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | Sem novas dependências; os 608 testes atuais continuam passando. | P0 | CA01 |
| RNF02 | Busca operável só por teclado (WCAG 2.1 AA). | P1 | CA07 |

### Dependências técnicas

- `src/router.js`, `src/components/search-overlay.js`, `src/pages/poem.js`, `src/pages/home.js`, `src/components/poem-comments.js`, `src/utils/navigation.js`. RF02 e RF03 devem ser feitos juntos.

### Recursos necessários

- N/A

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado que abri a busca na Home, quando clico num resultado, então o poema abre e "Voltar" retorna à Home.
- [x] **CA02:** Dado um poema com narração tocando, quando abro e fecho a busca, então o áudio e a rolagem permanecem; um ano em `/arquivo` rola até a seção.
- [x] **CA03:** Dado um carregamento lento, quando navego para outra página antes de terminar, então o conteúdo antigo nunca aparece.
- [x] **CA04:** Dado um poema "Mar", então a aba mostra "Mar — ...".
- [x] **CA05:** Dado `/sobre` → `/aleatorio`, quando aperto Voltar, então volto a `/sobre`.
- [x] **CA06:** Dado um arrasto no controle de narração ou Cmd+←, então o app não troca de poema.
- [x] **CA07:** Dado somente o teclado, então consigo buscar, percorrer os resultados com Tab e abrir com Enter.
- [x] **CA08:** Dada uma rede lenta, quando clico num link, então o esqueleto aparece em até 200ms.

## O que a atividade não inclui

- Reescrever o router ou adotar framework: motivo: complexo demais para o problema.

### Considerado para o futuro (P2)

- Restaurar a posição de rolagem ao voltar para listas.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | N/A | | Não | |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Clique no resultado | e2e/manual | CA01 | Buscar "mar" e clicar | URL do poema |
| CT02 | `popstate` só de estado/hash | unit | CA02 | Disparar `popstate` na mesma rota | Sem nova renderização |
| CT03 | Corrida de rotas | unit | CA03 | Resolver a rota A depois da B | DOM mostra B |
| CT04 | Título | unit | CA04 | Renderizar poema e 404 | Títulos corretos |
| CT05 | Histórico | unit | CA05 | Navegar e voltar | Rota anterior |
| CT06 | Gestos e teclas | unit | CA06 | Toque em `input[type=range]`; `keydown` com `metaKey` | Sem navegação |
| CT07 | Teclado | manual | CA07 | Tab e Enter | Poema abre |
| CT08 | Rede lenta | manual | CA08 | Limitar rede e clicar | Esqueleto visível |

## URL Complementar

- Requisitos originais: auditoria de 2026-12-23.
- Issue / PR relacionado: N/A
