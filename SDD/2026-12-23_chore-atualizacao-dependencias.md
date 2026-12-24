# [CHORE] Atualização de dependências e correção de vulnerabilidades

> **Status:** Em revisão (Etapas 1 a 5 implementadas e publicadas) · **Prioridade geral:** P0 (etapa 1)
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** corrigir as vulnerabilidades e atualizar os pacotes da raiz e de `functions/` em etapas isoladas.
- **Problema e evidência** (`npm audit` e `npm outdated` em 2026-12-23):

| Onde | Pacote | Atual | Alvo | Observação |
|------|--------|-------|------|------------|
| raiz | vite | 8.3.6 | 8.4.5 | **Crítica** (RCE no servidor de dev exposto na rede; corrigida em 8.3.7). Alerta Dependabot aberto |
| raiz | parse5 (via jsdom) | 8.1.0 | corrigida | Alta (negação de serviço), só em teste/build |
| raiz | semver 6 (via gh-pages) | 6.3.1 | corrigida | Moderada (ReDoS) |
| functions | semver 7 | ≤7.8.5 | corrigida | Moderada (ReDoS) |
| raiz | firebase | 13.2.0 | 13.5.1 | minor |
| raiz | @zumer/snapdom | 3.7.1 | 3.11.1 | minor; afeta os cartões de compartilhamento |
| raiz | nodemailer | 10.3.1 | 10.6.11 → 11.1.0 | 11 é major |
| raiz | satori | 0.63.2 | 0.67.1 | 0.x; 0.65 trocou o motor de fontes (harfrust) |
| raiz | dotenv / eslint / globals / jsdom / vitest | | 18.0.10 / 10.17.0 / 17.15.1 / 31.3.0 / 5.1.2 | patch/minor |
| functions | firebase-admin / firebase-functions | 14.5.0 / 7.4.0 | 14.7.0 / 7.4.1 | minor/patch |
| functions | nodemailer | 10.3.1 | 10.6.11 → 11.1.0 | 11 é major |

  - PRs abertos com CI verde: nfbrentano/poemas#43 (raiz) e nfbrentano/poemas#44 (functions). Estão um pouco atrás das versões acima.
  - Node diverge: CI 26, `daily-poem.yml` usa `'node'` (flutuante), functions 22, máquina local 24. O README diz "20+" e aponta para `GEMINI.md`/`CLAUDE.md`, removidos.
- **Impacto de não fazer:** servidor de desenvolvimento vulnerável, endereços de e-mail mal interpretados (Nodemailer < 10.6.11) e acúmulo de atualizações.
- **Para quem é destinado:** mantenedor.
- **História de usuário:** Como mantenedor, quero dependências sem alertas para publicar com segurança.
- **Como saberemos que deu certo:** `npm audit` com 0 vulnerabilidades nos dois pacotes; lint, testes e build verdes.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | **Etapa 1:** `vite` ≥ 8.3.7 e `npm audit fix` na raiz e em `functions/`. | P0 | CA01 |
| RF02 | **Etapa 2:** atualizar minor/patch (mesclar ou refazer os PRs 43 e 44) e subir os pisos no `package.json`. | P1 | CA02 |
| RF03 | **Etapa 3:** `nodemailer` 11 nos dois pacotes, seguindo o guia de migração e tratando `info.rejected`. | P1 | CA03 |
| RF04 | **Etapa 4:** `satori` 0.67, comparando as imagens OG antes e depois. | P2 | CA04 |
| RF05 | **Etapa 5:** alinhar a versão do Node (`.nvmrc` + workflows) e corrigir o README. | P2 | CA05 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | Um commit/PR por etapa, para reverter isoladamente. | P1 | CA02 |

### Dependências técnicas

- `package.json`, `functions/package.json`, lockfiles, workflows. RF03 combina com `2026-12-23_fix-newsletter-envio-e-descadastro.md`.

### Recursos necessários

- Deploy manual das functions após as etapas 1 a 3.

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado o projeto após a etapa 1, quando rodo `npm audit` na raiz e em `functions/`, então há 0 vulnerabilidades.
- [x] **CA02:** Dadas as versões novas, então `npm run lint`, `npm run build` e `npm test -- --run` passam, e o cartão de compartilhamento é gerado corretamente.
- [x] **CA03:** Dado o Nodemailer 11, quando envio um teste, então o e-mail chega; endereço inválido aparece como falha sem desativar ninguém indevidamente.
- [x] **CA04:** Dado o `satori` novo, então acentos e fontes nas imagens OG continuam corretos.
- [x] **CA05:** Dado o repositório, então uma única versão de Node é referenciada e o README não tem links quebrados.

> **Verificação do CA03 (2026-12-24):** o revisor confirmou em produção que a inscrição funcionou com o e-mail real. O endereço inválido foi testado em servidor SMTP local e em teste automatizado, não pelo Gmail.

## O que a atividade não inclui

- Migrar as functions para Node 24: motivo: outra iniciativa; planejar antes do fim do suporte do Node 22 (abril de 2027, confirmar no calendário oficial).

### Considerado para o futuro (P2)

- Auto-merge do Dependabot para patches com CI verde.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | Nodemailer 11 saiu em 2026-12-22. Esperar uma ou duas semanas antes da etapa 3? | dev | Não | Recomendado esperar; 10.6.11 já corrige os casos conhecidos. Em 2026-12-24 o revisor pediu a implementação: etapa 3 feita com 11.1.0. |
| D02 | O override `minimatch ^11` ainda é necessário? | dev | Não | Não — removido na raiz e em `functions/` na etapa 2 (`eslint`, `@eslint/config-array` e `glob` já declaram `^11.0.5` nativamente; `npm audit` segue com 0 vulnerabilidades). |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Auditoria | manual | CA01 | `npm audit` nos dois pacotes | 0 vulnerabilidades |
| CT02 | Regressão | integração | CA02 | lint, build, test; gerar cartão | Tudo verde |
| CT03 | Envio de teste | manual | CA03 | Enviar ao próprio e-mail e a um inválido | Resultados esperados |
| CT04 | Imagens OG | manual | CA04 | Comparar amostra com acentos | Sem diferença visível |
| CT05 | Node e README | manual | CA05 | Revisar arquivos | Consistentes |

## URL Complementar

- Documentação técnica: [guia Nodemailer 11](https://nodemailer.com/guides/upgrading-to-v11); [aviso do Vite](https://github.com/advisories/GHSA-p4f5-76q4-ffq7).
- Requisitos originais: auditoria de 2026-12-23.
- Issue / PR relacionado: nfbrentano/poemas#43, nfbrentano/poemas#44
