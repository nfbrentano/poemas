# [FIX] Segurança: limitar escritas anônimas e confirmar inscrições

> **Status:** Em revisão (RF01, RF02, RF03, RF04 e RF06 implementados; RF05 / App Check com código pronto e desligado; falta a chave reCAPTCHA Enterprise e a ativação) · **Prioridade geral:** P1
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** reduzir o que um visitante anônimo consegue injetar, forjar ou disparar.
- **Problema e evidência:**
  1. `src/pages/admin/comments.js:45-46` e `subscribers.js:69` inserem o ID do documento no HTML sem escape, e anônimos escolhem o ID. A CSP bloqueia script inline, mas permite marcação de redirecionamento ou phishing no painel.
  2. `functions/index.js:49-74` e `newsletter-helpers.js:117-148`: qualquer pessoa inscreve ou **reativa** o e-mail de terceiros, sem confirmação, limite de taxa ou `maxInstances`.
  3. `firestore.rules:113-127`: criação anônima direta em `subscribers` continua permitida, sem `active` nem token, embora a inscrição passe pela função.
  4. `firestore.rules:52-66, 95-111, 136-171`: sem App Check, é possível forjar `page_views` (que alimentam "Mais lidos" e o `llms.txt`), inflar reações e inundar `error_logs`.
- **Impacto de não fazer:** abuso de cota e custo, reputação do Gmail, métricas falsas e conteúdo injetado no painel.
- **Para quem é destinado:** o autor e terceiros que poderiam ser inscritos sem querer.
- **História de usuário:** Como dono do site, quero que só ações legítimas entrem no banco e na lista.
- **Como saberemos que deu certo:** testes de regras negam os casos abaixo; nenhum e-mail é enviado a endereço não confirmado.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | Aplicar `escapeHtml` a todo ID inserido em HTML no painel. | P0 | CA01 |
| RF02 | Criação em `subscribers` só por admin (regras). | P0 | CA02 |
| RF03 | Double opt-in: novo ou reativado fica pendente até confirmar pelo link enviado. Assinantes atuais permanecem ativos. | P1 | CA03 |
| RF04 | Limite de taxa e `maxInstances` em `subscribeNewsletter`. | P1 | CA04 |
| RF05 | App Check (reCAPTCHA Enterprise) no Firestore e nas functions públicas. | P2 | CA05 |
| RF06 | ID determinístico para reações (poema + sessão + emoji). | P2 | CA06 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | Leitores legítimos continuam sem precisar de login. | P0 | CA05 |
| RNF02 | Resposta da inscrição não revela se o e-mail já existe. | P0 | CA03 |

### Dependências técnicas

- `firestore.rules`, `functions/`, `src/pages/admin/`, `src/utils/firebase.js`, CSP em `index.html` (para o reCAPTCHA).
- Deploy manual de regras e functions.

### Recursos necessários

- Chave reCAPTCHA Enterprise (só para RF05).

### Como ativar o App Check (RF05)

1. Criar a chave reCAPTCHA Enterprise (tipo site) para `nfgbrentano.art.br` e registrar o app web em Firebase → App Check.
2. Criar a variável `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` no GitHub (Settings → Secrets and variables → Actions → Variables) e rodar o deploy do site.
3. Acompanhar as métricas do App Check por alguns dias.
4. Só então definir `APP_CHECK_ENFORCE=true` em `functions/.env` e publicar as functions (vale para `subscribeNewsletter`; confirmação e descadastro ficam de fora).
5. **Não impor no Firestore ainda:** `generate-sitemap`, `generate-rss`, `generate-llms`, `prerender` e `send-daily-poem` usam o SDK web sem token e passariam a ser recusados. Antes, migrá-los para o Admin SDK.

### Captcha na newsletter (Cloudflare Turnstile)

Pedido do revisor em 2026-12-24. Protege só a inscrição; não substitui o App Check no Firestore.

1. No painel da Cloudflare → Turnstile, criar um widget (modo *Managed*) para `nfgbrentano.art.br`.
2. Gravar a chave secreta, sem passá-la pelo chat: `npx firebase-tools functions:secrets:set TURNSTILE_SECRET_KEY --project production`.
3. Criar a variável `VITE_TURNSTILE_SITE_KEY` no GitHub Actions (Variables) e publicar o site.
4. Só com o site já no ar, publicar as functions: a partir daí a inscrição sem token é recusada.

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado um documento com ID contendo `">`, quando o painel o lista, então nenhum elemento novo é criado.
- [x] **CA02:** Dado um cliente anônimo, quando tenta criar em `subscribers`, então é negado.
- [x] **CA03:** Dada uma inscrição não confirmada, quando a newsletter é enviada, então o endereço não recebe.
- [x] **CA04:** Dadas muitas inscrições em sequência da mesma origem, então as excedentes são recusadas.
- [ ] **CA05:** Dado App Check em modo de imposição, então o site funciona e uma chamada direta com a chave pública é recusada.
- [x] **CA06:** Dada a mesma reação repetida na mesma sessão, então existe um único documento.

## O que a atividade não inclui

- Login para leitores: motivo: contraria a proposta do site.

### Considerado para o futuro (P2)

- Alerta quando o volume de escritas anônimas sair do padrão.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | O double opt-in vale o atrito na inscrição? | PO | Não | Sim — implementado em RF03 (novos/reativados ficam pendentes até confirmar via `/confirmar-inscricao`). |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | ID malicioso | unit | CA01 | Renderizar lista com ID contendo aspas | Texto escapado |
| CT02 | Regra de `subscribers` | unit (emulador) | CA02 | `setDoc` anônimo | `permission-denied` |
| CT03 | Pendente não recebe | unit | CA03 | Inscrever e enviar | 0 e-mails ao pendente |
| CT04 | Limite de taxa | unit | CA04 | Repetir chamadas | 429 |
| CT05 | App Check | manual | CA05 | Testar site e chamada direta | Site ok, chamada negada |
| CT06 | Reação repetida | unit | CA06 | Reagir duas vezes | 1 documento |

## URL Complementar

- Discussões relacionadas: `SDD/DONE/2026-11-24_fix-seguranca-functions-rules-e-integridade-admin.md`.
- Requisitos originais: auditoria de 2026-12-23.
- Issue / PR relacionado: N/A
