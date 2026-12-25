# [FIX] Newsletter: envio seguro contra falhas, descadastro em um clique e assinantes sem duplicidade

> **Status:** Concluída · **Prioridade geral:** P0
> **Autor:** Claude Code · **Revisor:** Natanael Fernando Gatti Brentano · **Criada em:** 2026-12-23 · **Atualizada em:** 2026-12-24

## Detalhes da Atividade

- **O que precisa ser feito:** impedir que falhas de SMTP apaguem a lista de assinantes, fazer o descadastro em um clique funcionar, evitar reenvios duplicados e unificar o cadastro de assinantes.
- **Problema e evidência:**
  1. `functions/index.js:251-270`: qualquer erro de `sendMail` (senha de app expirada, cota, timeout) grava `active: false` no assinante, sem `unsubscribed_at` nem motivo. Com senha inválida, a lista inteira é desativada antes do erro final.
  2. `functions/index.js:242-245` e `scripts/send-daily-poem.js:157-160`: o cabeçalho `List-Unsubscribe` aponta para o site estático. Um POST para `/unsubscribe` no GitHub Pages responde **405** (testado no site em 2026-12-23 com token fictício). `unsubscribeNewsletter` (`functions/index.js:88`) só lê `req.body.token`, e o POST de um clique não leva token no corpo.
  3. `functions/index.js:139-142`: envio com `targetEmail` usa o token `daily-test-token`, então o link de cancelamento do destinatário real não funciona.
  4. `functions/index.js:103-107, 229-280`: a função tem o timeout padrão (60s), sem registro por destinatário. Um envio interrompido não deixa log, e reenviar repete os primeiros destinatários.
  5. `functions/index.js:306`: a contagem retornada é `subscribers.length`, incluindo falhas.
  6. `src/pages/admin/subscribers.js:129-152`: o cadastro manual usa ID aleatório e não normaliza o e-mail; `functions/newsletter-helpers.js:116` procura por `doc(email)`. A mesma pessoa pode ter dois documentos e receber duas vezes.
  7. `src/pages/admin/emails.js:351-380`: "Reenviar" num log de envio individual dispara para todos os assinantes.
- **Impacto de não fazer:** perda silenciosa de assinantes, leitores sem conseguir cancelar (risco de marcação como spam e bloqueio da conta Gmail) e e-mails duplicados.
- **Para quem é destinado:** leitores assinantes e o autor/administrador.
- **História de usuário:** Como autor, quero enviar a newsletter sem perder assinantes por uma falha temporária, para confiar na lista.
- **Como saberemos que deu certo:** 0 assinantes desativados por erro que não seja recusa permanente do endereço; cancelamento pelo botão do Gmail funciona; um envio repetido não duplica e-mails.

## Requisitos da Atividade

### Requisitos funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RF01 | Desativar assinante apenas em recusa permanente do destinatário (550 / 5.1.1), gravando `deactivated_reason` e `deactivated_at`. | P0 | CA01 |
| RF02 | Abortar o envio em erro de autenticação ou cota, sem alterar assinantes. | P0 | CA02 |
| RF03 | `List-Unsubscribe` aponta para a URL da função `unsubscribeNewsletter`; a função aceita `token` na query string em POST. O link visível continua no site. | P0 | CA03 |
| RF04 | Envio individual usa o token real do assinante; se o e-mail não for assinante, omite link e cabeçalhos de cancelamento. | P1 | CA04 |
| RF05 | Registrar por campanha quem já recebeu e pular esses destinatários num reenvio; aumentar `timeoutSeconds` e usar transporte SMTP com pool. | P0 | CA05 |
| RF06 | Retornar e registrar `successCount` e `failCount`. | P1 | CA06 |
| RF07 | Cadastro manual normaliza o e-mail (`trim` + minúsculas) e o usa como ID; migrar/deduplicar documentos existentes preservando o token e o estado "cancelado". | P1 | CA07 |
| RF08 | "Reenviar" num log individual envia somente para o `target_email`. | P1 | CA08 |

### Requisitos não-funcionais

| ID | Descrição | Prioridade | CAs |
|----|-----------|------------|-----|
| RNF01 | Links de cancelamento já enviados continuam válidos. | P0 | CA03 |
| RNF02 | A migração de assinantes tem modo `--dry-run` que lista o que mudaria. | P0 | CA07 |

### Dependências técnicas

- `functions/index.js`, `functions/newsletter-helpers.js`, `scripts/send-daily-poem.js`, `src/pages/admin/emails.js`, `src/pages/admin/subscribers.js`.
- `firebase deploy --only functions` manual (o `deploy.yml` publica só o site).

### Recursos necessários

- Acesso de admin ao Firebase para o deploy e para verificar assinantes já afetados.

## Critérios de Aceitação / Entregas

- [x] **CA01:** Dado um assinante cujo endereço é recusado com 550 5.1.1, quando a newsletter é enviada, então só ele é desativado, com o motivo gravado.
- [x] **CA02:** Dado que a senha SMTP é inválida, quando o envio é disparado, então ele é abortado com erro e **nenhum** assinante é alterado.
- [x] **CA03:** Dado um POST para a URL do cabeçalho com `token` na query e corpo `List-Unsubscribe=One-Click`, então o assinante é desativado e a resposta é 200; o POST antigo com `token` no corpo continua funcionando.
- [x] **CA04:** Dado um envio individual a um assinante, então o link de cancelamento usa o token dele.
- [x] **CA05:** Dado um envio interrompido na metade, quando o admin reenvia, então quem já recebeu não recebe de novo.
- [x] **CA06:** Dado um envio com 2 falhas em 10, então o painel mostra 8 enviados e 2 falhas.
- [x] **CA07:** Dado `Ana@X.com` cadastrado manualmente, quando ela assina pelo site como `ana@x.com`, então existe um único documento.
- [x] **CA08:** Dado um log de envio individual, quando o admin clica "Reenviar", então apenas aquele endereço recebe.

## Notas de implementação

- A campanha é o poema (`newsletter_campaigns/{poemId}/recipients`): um reenvio só alcança quem ainda não recebeu, inclusive depois de um envio concluído. Poemas enviados antes desta mudança não têm registro.
- Endereço reservado sem confirmação (função interrompida) não é reenviado; aparece como "sem confirmação".
- A inscrição unificada guarda os tokens antigos em `previous_tokens` (RNF01).
- O cabeçalho do e-mail diário perdeu o One-Click: não há inscrição a cancelar nesse envio.
- A recusa permanente só é detectada quando o SMTP a informa na hora. Devoluções posteriores chegam por e-mail e não são processadas.
- Ordem de publicação: `firebase deploy --only functions` junto com o site (o painel novo funciona com as duas versões) e depois `scripts/dedupe-subscribers.js --dry-run`.

- Migração de assinantes (`dedupe-subscribers.js`) executada em 2026-12-24 pelo revisor.

## O que a atividade não inclui

- Confirmação de inscrição por e-mail (double opt-in): motivo: está em `2026-12-23_fix-seguranca-escritas-anonimas.md`.
- Trocar o Gmail SMTP por um provedor de envio: motivo: prematuro para o volume atual.

### Considerado para o futuro (P2)

- Fila de envio (Cloud Tasks) se a lista passar do limite diário do Gmail.

## Dúvidas em aberto

| # | Dúvida | Responsável (PO/dev/design) | Bloqueante? | Resposta |
|---|--------|-----------------------------|-------------|----------|
| D01 | Há assinantes `active: false` sem `unsubscribed_at` em produção? Foram desativados por falha e devem ser reativados? | PO | Não | Há 26 (simulação de 2026-12-24), provavelmente desativados por falha de envio. Continuam inativos; reativar ainda não foi decidido. |
| D02 | A versão das functions em produção é a mesma do repositório? | dev | Não | Sim, publicadas a partir da `main` em 2026-12-24. |

## Sugestões de casos de teste

| # | Cenário | Tipo | Cobre | Passos | Resultado esperado |
|---|---------|------|-------|--------|--------------------|
| CT01 | Recusa permanente | unit | CA01 | Mock de transporte retorna `responseCode: 550` para 1 endereço | Só esse é desativado |
| CT02 | Falha de autenticação | unit | CA02 | Transporte lança `EAUTH` | Nenhum `update` em `subscribers` |
| CT03 | Um clique | unit | CA03 | POST com token na query, depois no corpo | 200 nos dois casos |
| CT04 | Envio individual | unit | CA04 | `targetEmail` de assinante existente | HTML contém o token dele |
| CT05 | Reenvio | unit | CA05, CA06 | Falhar após N envios e repetir | Sem duplicatas; contagens corretas |
| CT06 | Deduplicação | unit | CA07 | Dois documentos para o mesmo e-mail | Um documento; cancelado prevalece |
| CT07 | Reenviar individual | unit | CA08 | Clicar em log `individual` | Chamada com `targetEmail` |

## URL Complementar

- Documentação técnica: `functions/index.js`, `functions/newsletter-helpers.js`; [upgrade do Nodemailer 11](https://nodemailer.com/guides/upgrading-to-v11).
- Requisitos originais: auditoria de 2026-12-23.
- Issue / PR relacionado: N/A
