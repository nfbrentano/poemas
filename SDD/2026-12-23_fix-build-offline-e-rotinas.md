# [FIX] Build sem fallback silencioso, modo offline confiável e rotina diária

> **Status:** Rascunho · **Prioridade geral:** P1
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-23

## Detalhes da Atividade

- **O que precisa ser feito:** impedir a publicação de um site incompleto, fazer o offline funcionar e estabilizar a rotina diária.
- **Problema e evidência:**
  1. **Build pode publicar dados antigos com sucesso**: se o Firestore retornar vazio, `scripts/prerender.js` usa o XML do WordPress de abril e sai com 0 (159 poemas em vez de 241). `package.json` usa `script com --env-file || script sem env`, que no `npm run deploy` local pode cair no mesmo fallback após um erro qualquer.
  2. **Offline provavelmente quebra** na primeira visita e após cada deploy (`public/sw.js:2-14, 52-63`): JS/CSS de `/assets/` não são pré-cacheados e `activate` apaga o cache anterior, inclusive poemas visitados e sons.
  3. **Resultado vazio fica em cache na sessão** (`search-overlay.js:284-299`, `navigation.js:33-41`): abrir a busca offline sem cópia local deixa busca e "aleatório" quebrados até recarregar.
  4. **E-mail diário repete e pula dias**: o cron das 12:00 UTC tem rodado com horas de atraso; em 2026-12-16 (BRT) houve dois envios do mesmo poema. Os destinatários padrão são só o autor.
  5. O rebuild diário depende de `if: success()`: falha no Gmail deixa o "Poema do dia" e "Mais lidos" desatualizados.
- **Impacto de não fazer:** risco de o site "voltar no tempo" sem aviso e de o PWA não cumprir o offline anunciado.
- **Para quem é destinado:** leitores e o autor.
- **História de usuário:** Como autor, quero que um build com problema falhe em vez de publicar conteúdo velho.
- **Como saberemos que deu certo:** build com 0 poemas e chave presente falha; recarregar offline exibe o site; no máximo 1 e-mail por dia BRT.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | Trocar `\|\|` por `--env-file-if-exists`; falhar quando houver `apiKey` e 0 poemas; fallback só com flag explícita (PR sem segredos). | P0 | CA01 |
| RF02 | Pré-cachear a lista de assets gerada no build; manter caches de conteúdo e sons entre versões. | P1 | CA02 |
| RF03 | Não cachear lista vazia; invalidar junto com `invalidatePoemsCache` e ao voltar a ficar online. | P1 | CA03 |
| RF04 | Registrar a data BRT do último envio e não repetir; agendar fora da hora cheia. | P2 | CA04 |
| RF05 | Disparar o rebuild diário mesmo que o e-mail falhe. | P1 | CA05 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | O pré-cache não passa de 1 MB. | P1 | CA02 |

### Dependências técnicas

- `package.json`, `scripts/*.js`, `public/sw.js`, `vite.config.js`, `.github/workflows/daily-poem.yml`.

### Recursos necessários

- N/A

## Critérios de Aceitação / Entregas

- [ ] **CA01:** Dado Firestore vazio ou inacessível com `apiKey` definida, quando o build roda, então termina com erro e nada é publicado.
- [ ] **CA02:** Dada uma única visita online, quando recarrego offline, então a página abre com estilo e scripts; poemas visitados sobrevivem a um novo deploy.
- [ ] **CA03:** Dada uma busca feita offline sem dados, quando a conexão volta, então os resultados aparecem sem recarregar.
- [ ] **CA04:** Dadas duas execuções no mesmo dia BRT, então só um e-mail é enviado.
- [ ] **CA05:** Dada uma falha de SMTP, então o deploy diário ainda é disparado.

## O que a atividade não inclui

- Adotar Workbox: motivo: avaliar só se o ajuste manual ficar complexo.

### Considerado para o futuro (P2)

- Agendador externo pontual para a rotina diária.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | O e-mail diário só para o autor ainda é útil? | PO | Não | |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Build sem dados | integração | CA01 | Mock retorna vazio | Saída diferente de 0 |
| CT02 | Offline após 1 visita | manual | CA02 | Visitar, desligar rede, recarregar | Site completo |
| CT03 | Reconexão | unit | CA03 | Vazio e depois com dados | Lista preenchida |
| CT04 | Envio repetido | unit | CA04 | Executar duas vezes | 1 envio |
| CT05 | Falha no e-mail | manual | CA05 | Revisar condição do workflow | Deploy roda |

## URL Complementar

- Requisitos originais: auditoria de 2026-12-23.
- Issue / PR relacionado: N/A
