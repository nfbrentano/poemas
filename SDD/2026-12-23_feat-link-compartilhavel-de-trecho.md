# [FEAT] Link compartilhável para um trecho do poema

> **Status:** Em revisão · **Prioridade geral:** P2
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** permitir copiar um link que abre o poema já destacando o trecho selecionado.
- **Problema e evidência:** a seleção de texto já oferece "Compartilhar trecho" e "Gerar imagem" (`src/utils/poem-template.js:515-519`), mas quem recebe não é levado ao trecho.
- **Impacto de não fazer:** baixo; o compartilhamento perde o contexto do verso escolhido.
- **Para quem é destinado:** leitores que compartilham e quem recebe o link.
- **História de usuário:** Como leitor, quero enviar um verso de que gostei, para a pessoa ver exatamente aquele trecho dentro do poema.
- **Como saberemos que deu certo:** o link abre com o trecho visível e destacado em 100% dos casos de teste.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | "Compartilhar trecho" inclui o link `/poema/<slug>/?versos=3-6`. | P0 | CA01 |
| RF02 | Ao abrir, rolar até o trecho, destacá-lo e revelar as estrofes necessárias. | P0 | CA02 |
| RF03 | Parâmetro inválido ou fora do intervalo abre o poema normalmente. | P0 | CA03 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | A URL leva apenas números de verso, nunca o texto. | P0 | CA01 |
| RNF02 | Canonical continua sem o parâmetro; destaque respeita "reduzir movimento". | P0 | CA04 |

### Dependências técnicas

- `src/pages/poem.js`, `src/utils/poem-template.js`, `src/utils/seo.js`, `public/404.html`. Depende do RF02 de `2026-12-23_fix-navegacao-spa-e-busca.md`.

### Recursos necessários

- N/A

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado que selecionei os versos 3 a 6, quando compartilho, então o link termina em `?versos=3-6` e não contém o texto.
- [x] **CA02:** Dado esse link, quando é aberto, então os versos 3 a 6 ficam visíveis e destacados.
- [x] **CA03:** Dado `?versos=999` ou `?versos=abc`, então o poema abre sem destaque e sem erro no console.
- [x] **CA04:** Dado o link com parâmetro, então a canonical é `/poema/<slug>/` e não há animação com "reduzir movimento".

## O que a atividade não inclui

- Imagem Open Graph por trecho: motivo: site estático; exigiria gerar imagens sob demanda.

### Considerado para o futuro (P2)

- Contar os trechos mais compartilhados.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | Se o poema for editado, o link pode apontar para outros versos. É aceitável? | PO | Não | Sugestão: sim. |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Geração do link | unit | CA01 | Selecionar versos | `?versos=3-6` |
| CT02 | Abertura com destaque | unit | CA02 | Renderizar com parâmetro | Versos marcados |
| CT03 | Inválidos | unit | CA03 | `999`, `abc`, `6-3` | Sem destaque |
| CT04 | SEO e movimento | unit | CA04 | Inspecionar canonical e CSS | Conforme |

## URL Complementar

- Requisitos originais: proposta da auditoria de 2026-12-23.
- Discussões relacionadas: `SDD/DONE/2026-11-13_feat-cartao-por-estrofe-e-historico-leitura.md`.
- Issue / PR relacionado: N/A
