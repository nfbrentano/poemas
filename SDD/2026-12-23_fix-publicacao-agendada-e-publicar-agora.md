# [FIX] Publicação: agendamento que funciona, sem deslocar o horário nem notificar em dobro

> **Status:** Em revisão · **Prioridade geral:** P0
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** publicar poemas agendados automaticamente, preservar o horário escolhido, impedir publicação/notificação em duplicidade e garantir que o link enviado abra.
- **Problema e evidência:**
  1. Nada publica agendados hoje: `.github/workflows/publish-scheduled.yml` só tem `workflow_dispatch` (SDD 2026-11-19), mas o editor afirma "Este poema será publicado automaticamente em..." (`src/pages/admin/editor.js:218-219`). A falha original era bloqueio de referer na autenticação, tratada em 2026-11-17; o cron não foi reativado depois.
  2. `editor.js:217` preenche o `datetime-local` com o ISO em UTC e `:350` o relê como hora local: cada gravação soma 3h (09:00 → 12:00 → 15:00). A restauração de rascunho (`:576-577`) faz o mesmo.
  3. `editor.js:784-824`: o botão "Publicar Agora" só é desabilitado depois de um `await`. Duplo clique pula a confirmação; triplo clique pode inserir o poema e enviar newsletter/push duas vezes.
  4. `scripts/publish-scheduled-poems.js:44-52`: zera as flags e grava `newsletter_sent_at` / `push_sent_at` **antes** de enviar; falha de envio nunca é repetida.
  5. Mudar um agendado para "Publicado" e usar "Gravar" esconde as caixas de notificação (`editor.js:506-508`): nada é enviado e as flags continuam `true`.
  6. Publicar pelo painel não dispara rebuild. `public/404.html` só carrega a SPA para rotas conhecidas no build, então o link do e-mail/push pode dar 404 até o rebuild diário.
- **Impacto de não fazer:** poemas agendados nunca saem, horários errados e leitores recebendo link quebrado ou avisos repetidos.
- **Para quem é destinado:** o autor/administrador e os leitores notificados.
- **História de usuário:** Como autor, quero agendar um poema e ter certeza de que ele sai no horário e que o link abre.
- **Como saberemos que deu certo:** agendados publicados em até 1h do horário; 0 deslocamento após N gravações; link novo abre imediatamente.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | Publicador automático: Cloud Function agendada (Admin SDK, sem senha) que promove vencidos e dispara o deploy. | P0 | CA01 |
| RF02 | Converter ISO ↔ hora local com um único par de funções, usado no editor e na restauração de rascunho. | P0 | CA02 |
| RF03 | Trava síncrona em "Publicar Agora" antes do primeiro `await`; aplicar o mesmo aos botões de exclusão em `list.js` e `collections.js`. | P0 | CA03 |
| RF04 | Marcar `*_sent_at` somente após envio bem-sucedido; falha mantém a flag e marca a execução como falha. | P0 | CA04 |
| RF05 | "Gravar" numa transição para "Publicado" oferece as notificações ou limpa as flags explicitamente. | P1 | CA05 |
| RF06 | `404.html` entrega `/poema/*`, `/colecao/*` e `/sentimento/*` à SPA mesmo que não estejam nas rotas do build. | P0 | CA06 |
| RF07 | Corrigir textos que descrevem o agendamento (editor e README, que ainda cita cron horário). | P1 | CA07 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | Executar o publicador duas vezes não publica nem notifica de novo (idempotência). | P0 | CA01 |
| RNF02 | Datas exibidas em America/Sao_Paulo. | P0 | CA02 |

### Dependências técnicas

- `functions/`, `src/pages/admin/editor.js`, `scripts/publish-scheduled-poems.js`, `public/404.html`, `.github/workflows/`.
- Funções de envio de `2026-12-23_fix-newsletter-envio-e-descadastro.md` (fazer aquele antes).

### Recursos necessários

- Plano Blaze (já exigido pelas functions) e um token do GitHub com permissão mínima (`actions: write` só neste repositório) como secret da função.

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado um poema agendado vencido, quando o publicador roda, então ele vira `published` uma única vez e um deploy é disparado.
- [x] **CA02:** Dado um agendamento às 09:00, quando o poema é reaberto e gravado 3 vezes, então continua 09:00.
- [x] **CA03:** Dado um triplo clique rápido em "Publicar Agora", então aparece só o pedido de confirmação e nada é enviado.
- [x] **CA04:** Dado que o envio da newsletter falha, então `newsletter_sent_at` fica vazio e a execução é reportada como falha.
- [x] **CA05:** Dado um agendado mudado para "Publicado" via "Gravar", então não sobram flags de notificação pendentes sem aviso.
- [x] **CA06:** Dado um poema publicado após o último build, quando seu link é aberto diretamente, então o poema é exibido; um slug inexistente continua mostrando 404.
- [x] **CA07:** Dado o editor e o README, então o texto descreve o mecanismo que realmente existe.

### Como foi verificado (2026-12-24)

Testes automatizados com Firestore, SMTP, Web Push e API do GitHub simulados. **Nada foi executado contra produção**: a função ainda não foi publicada.

| CA | Evidência |
|----|-----------|
| CA01 | `src/scheduled-publish.test.js`: duas execuções seguidas e simultâneas geram 1 publicação, 1 deploy e 1 envio. O disparo real do `deploy.yml` depende do token (ver passos abaixo). |
| CA02 | `src/admin-publishing.test.js`: ida e volta do horário, gravação 3 vezes no editor e restauração de rascunho. |
| CA03 | Idem: triplo clique em "Publicar Agora" e clique duplo nas exclusões. |
| CA04 | `src/scheduled-publish.test.js` (envio rejeitado, sem `newsletter_sent_at`, execução com erro) e o equivalente no painel. |
| CA05 | `src/admin-publishing.test.js`: "Gravar" aceitando e recusando o envio. |
| CA06 | O script do `404.html` foi executado com slugs novos; a página do poema mostra 404 para slug inexistente. Falta conferir no GitHub Pages após o deploy. |
| CA07 | Teste sobre o texto do editor e do README, mais revisão. |

## Comportamento implementado

- A função `publishScheduledPoems` roda a cada hora cheia. Ordem: publica, pede o rebuild do site, envia newsletter e push. O rebuild leva alguns minutos, então um link aberto antes dele é atendido pela SPA (RF06).
- Envio que falha é repetido nas execuções seguintes por até 24h (a newsletter pula quem já recebeu; o push só é repetido se ninguém recebeu). Depois disso as flags ficam ligadas, `notify_skipped_reason` = `retry_window_expired` e o erro aparece em **Erros**.
- A execução com falha é marcada como falha no Cloud Scheduler e registrada em `error_logs`.
- Publicação manual pelo painel não dispara rebuild: o link abre pela SPA (RF06) e o rebuild diário gera a página estática.
- O workflow `publish-scheduled.yml` foi removido e `scripts/publish-scheduled-poems.js` virou um aviso, para não haver dois publicadores. A linha `publish:scheduled` do `package.json` pode ser apagada depois que a SDD de build/rotinas for integrada (o arquivo estava em uso por ela).

## Passos manuais para colocar no ar

Executar na raiz do repositório, depois de integrar o código à `main`:

1. Criar o token no GitHub: **Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token**. Em **Repository access**, escolher somente `nfbrentano/poemas`; em **Permissions > Repository**, **Actions: Read and write** (nada além disso). Anotar a data de expiração.
2. Gravar o token no Secret Manager (o comando pede o valor; não passar na linha de comando): `firebase functions:secrets:set GH_DISPATCH_TOKEN --project production`
3. Publicar as functions (o secret precisa existir antes): `firebase deploy --only functions --project production`. Na primeira vez o CLI pode pedir para ativar a API do Cloud Scheduler.
4. Conferir em **Google Cloud Console > Cloud Scheduler** o job de `publishScheduledPoems`, usar **Forçar execução** e ver o log da função.
5. Publicar o site (`deploy.yml`, automático no push para a `main`) para o novo `404.html` e o painel entrarem no ar.

Os secrets `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `SENDER_NAME`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` já são usados pelas demais functions e precisam existir.

## O que a atividade não inclui

- Pré-renderizar o poema sem rebuild: motivo: o rebuild já cobre SEO e Open Graph.

### Considerado para o futuro (P2)

- Indicador no painel com a última execução do publicador.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | Cloud Function agendada (recomendado) ou reativar o cron do GitHub Actions? O cron do GitHub tem atrasado horas neste repositório. | dev | Sim | Cloud Function agendada (`onSchedule`, Admin SDK), de hora em hora, `southamerica-east1`, fuso `America/Sao_Paulo`. |
| D02 | Há poemas agendados vencidos hoje? Publicar todos de uma vez dispararia as notificações. | PO | Sim | Publicar sem avisar: vencidos há mais de 24h no momento da publicação saem sem newsletter e push (flags desligadas, motivo em `notify_skipped_reason`); os mais recentes notificam normalmente. |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Vencido publicado uma vez | unit | CA01 | Rodar o publicador duas vezes com mocks | 1 update, 1 envio |
| CT02 | Ida e volta do horário | unit (TZ=America/Sao_Paulo) | CA02 | ISO → input → ISO, 3 vezes | Valor estável |
| CT03 | Cliques repetidos | unit | CA03 | 3 `click()` seguidos | 0 chamadas de publicação |
| CT04 | Falha de envio | unit | CA04 | Envio rejeita | Sem `sent_at` |
| CT05 | Gravar como publicado | unit | CA05 | Mudar status e gravar | Flags tratadas |
| CT06 | Rota nova no 404 | unit | CA06 | Executar o script do 404 com slug fora da lista | SPA carregada |
| CT07 | Revisão de textos | manual | CA07 | Ler editor e README | Coerentes |

## URL Complementar

- Discussões relacionadas: `SDD/DONE/2026-11-19_desativar-agendador-publish-scheduled.md`, `SDD/DONE/2026-11-17_fix-otimizacao-leituras-firestore-e-auth-ci.md`.
- Requisitos originais: auditoria de 2026-12-23.
- Issue / PR relacionado: N/A
