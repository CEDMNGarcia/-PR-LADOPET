# Conectar o site à Agenda do Google (grátis, sem servidor)

Com isto:

- **Agendou pelo site → aparece na sua Agenda do Google.**
- **Agendou pelo site → chega um e-mail para você (proprietário) com todos os
  dados + um botão para chamar o cliente no WhatsApp e confirmar.** O cliente
  também recebe um e-mail dizendo que o pedido foi recebido e aguarda confirmação.
- **Tem algo na sua Agenda do Google → o site NÃO deixa marcar naquele horário.**
  Ex.: você põe "Aniversário 12h–15h" na agenda; o site para de oferecer 13h e 14h
  naquele dia (e só naquele dia). Cancelou o compromisso? Os horários voltam.

Roda no Apps Script da conta Google da loja. O site envia apenas o ID do agendamento
e um token temporário do Firebase; o Apps Script valida a sessão e busca cliente e
pet no Firestore. Não há token fixo de API no JavaScript público.

> Se você **só quer o bloqueio** (site lendo a agenda) e nem quer instalar nada,
> pule para a seção "Alternativa mais simples" no fim.

---

## Passo 1 — Criar o script

1. Abra <https://script.google.com> e faça login com a conta da Lá no Pet.
2. Clique em **Novo projeto**.
3. Apague o conteúdo do arquivo `Código.gs` e cole **todo** o conteúdo do arquivo
   [`google-apps-script.gs`](google-apps-script.gs) deste projeto.
4. No topo do script, ajuste:
   - `CALENDAR_ID` — deixe `'primary'` para usar sua agenda principal, ou cole o ID
     de uma agenda separada só para atendimentos (recomendado — veja Passo 4).
   - `SHOP_PHONE` — o WhatsApp da loja (já vem com o número atual).
   - `SEND_CLIENT_EMAIL` — `false` envia somente para o dono.
5. Salve (ícone do disquete).

## Passo 2 — Publicar como App da Web

1. No canto superior direito: **Implantar → Nova implantação**.
2. Em "Selecionar tipo" (engrenagem) escolha **App da Web**.
3. Configure:
   - **Executar como:** Eu (sua conta)
   - **Quem pode acessar:** Qualquer pessoa
4. Clique em **Implantar**.
5. O Google vai pedir autorização — clique em **Autorizar acesso**, escolha sua
   conta, em "Google não verificou este app" clique em **Avançado → Acessar
   (nome do projeto)** e depois **Permitir**. (É seguro: o app é seu.)
   Ele vai pedir permissão para **Agenda** e para **enviar e-mail como você** —
   as duas são necessárias.
   A autorização também permite ao script validar a sessão Firebase e ler os
   documentos do usuário autenticado. O token é temporário e não fica gravado.

> **Já tinha instalado antes?** Depois de colar a versão nova (com e-mail), faça
> **Implantar → Gerenciar implantações → editar (lápis) → Versão: Nova versão →
> Implantar**. O Google vai pedir de novo a autorização, agora incluindo o envio
> de e-mail. A URL continua a mesma.
6. Copie a **URL do app da Web** (termina em `/exec`).

## Passo 3 — Configurar o destinatário

No editor do Apps Script, escolha `CONFIGURAR_EMAIL_PROPRIETARIO` e clique em
**Executar** usando a conta que deve receber os avisos. Isso grava o destinatário
em Script Properties, fora do código publicado. Depois execute `TESTAR_EMAIL` e
confira **Execuções** se houver erro.

## Passo 4 — Ligar no site

Abra o `script.js` e, lá no começo, no bloco `const AGENDA = { ... }`:

```js
const AGENDA = {
  modo: 'google',
  appsScriptUrl: 'https://script.google.com/macros/s/AKfy..../exec',
  timezone: 'America/Sao_Paulo',
  slotMinutos: 60,
  cacheSegundos: 60,
};
```

O código do site envia somente o ID do agendamento e o token temporário Firebase.
O Apps Script valida a sessão no Firebase e lê perfil, pet e agendamento usando
as regras Firestore do cliente antes de criar o evento e enviar o e-mail.

## Passo 5 (recomendado) — Usar uma agenda separada

Para não misturar atendimentos com sua vida pessoal:

1. Na Agenda do Google (web): menu de agendas → **+ → Criar nova agenda** →
   nome "Lá no Pet - Atendimentos" → Criar.
2. Abra as **Configurações** dessa agenda → seção **Integrar agenda** → copie o
   **ID da agenda** (algo como `abc123@group.calendar.google.com`).
3. Cole esse ID em `CALENDAR_ID` no script e **implante de novo**
   (**Implantar → Gerenciar implantações → editar → Nova versão → Implantar**).

## Como testar

1. No site, faça um agendamento de teste → ele deve aparecer na sua Agenda do Google
   em poucos segundos, e o **e-mail** deve chegar em você (e no cliente, se
   `SEND_CLIENT_EMAIL` estiver `true` e o cliente tiver e-mail).
2. Na Agenda do Google, crie um evento amanhã das 12h às 15h.
   Recarregue o site, vá em **Agendar banho**, escolha amanhã → os horários 13h e 14h
   não aparecem mais (ou aparecem como "Ocupado").
3. Apague esse evento na agenda → recarregue → os horários voltam.

> O site guarda a resposta da agenda por ~60 segundos (`cacheSegundos`) para ficar
> rápido. Se mudou algo na agenda agora, espere 1 minuto ou recarregue a página.

### Sobre os e-mails

- Vêm do **seu próprio Gmail** (o que você usou para criar o script), aparecendo
  como remetente **"Lá no Pet - Banheteria"**.
- **Limite grátis:** ~100 e-mails/dia (conta Gmail comum) ou ~1.500/dia (Google
  Workspace). Como cada agendamento manda 1–2 e-mails, dá de sobra.
- O e-mail do proprietário tem **botão verde** que abre o WhatsApp do cliente já
  com uma mensagem pronta de confirmação.
- O e-mail do cliente diz que o horário **aguarda confirmação** — ou seja, você
  liga/manda mensagem e confirma. (No site o agendamento aparece como "Agendado".)
- Se não quiser incomodar o cliente, ponha `SEND_CLIENT_EMAIL = false`: aí só
  você recebe, com todos os dados, e chama o cliente para confirmar.

---

## ⚠️ Resolvendo: "não chegou e-mail" e "foi para a agenda errada"

Esses dois problemas têm quase sempre **a mesma causa**: o script publicado ainda
é a versão antiga, ou as variáveis do topo não foram preenchidas.

### Passo 1 — Descobrir qual versão está no ar

Abra no navegador a **URL do seu app da web + `?action=config`**, assim:

```
https://script.google.com/macros/s/SEU_ID_AQUI/exec?action=config
```

- Se aparecer apenas `{"ok":true,"msg":"Lá no Pet - agenda API no ar"}`
  → **a versão publicada é a antiga** (sem e-mail). Siga o Passo 2.
- Se aparecer algo com `"versao":"v3-email-diagnostico"` → a versão é a nova.
  Confira nesse mesmo resultado:
  - `"agendaEmUso"` → precisa ser **Lá no Pet**, não o seu nome/e-mail pessoal
  - `"ownerEmailConfigurado": true` → se vier `false`, o `OWNER_EMAIL` está vazio
  - `"calendarIdEncontrado": false` → o ID da agenda está errado

### Passo 2 — Atualizar o script

1. Abra <https://script.google.com> → seu projeto.
2. Apague tudo do `Código.gs` e cole de novo o conteúdo **atual** de
   [`google-apps-script.gs`](google-apps-script.gs).
3. Preencha no topo:
   ```js
   var OWNER_EMAIL = 'seu-email@gmail.com';   // sem isso NENHUM e-mail é enviado
   var CALENDAR_ID = 'primary';               // troque pelo ID da agenda Lá no Pet
   ```
4. **Salve** (disquete).

### Passo 3 — Pegar o ID da agenda "Lá no Pet"

No editor do Apps Script, no menu suspenso de funções (no topo), escolha
**`LISTAR_MINHAS_AGENDAS`** e clique em **Executar**. Nos *Logs* vai aparecer:

```
Lá no Pet   =>   abc123...@group.calendar.google.com
```

Copie esse ID e cole em `CALENDAR_ID`. Salve.

### Passo 4 — PUBLICAR DE NOVO (o passo que costuma faltar!)

> **Salvar o arquivo NÃO atualiza o site.** É preciso criar uma nova versão da
> implantação, senão a URL continua servindo o código antigo.

**Implantar → Gerenciar implantações → ✏️ (lápis) → Versão: `Nova versão` → Implantar.**

A URL continua exatamente a mesma. O Google vai pedir a permissão nova de
**enviar e-mail como você** — aceite.

### Passo 5 — Conferir

1. Rode a função **`TESTAR_EMAIL`** no editor → deve chegar um e-mail de exemplo
   com o botão verde do WhatsApp.
2. Abra de novo a URL com `?action=config` e confira `agendaEmUso` e
   `ownerEmailConfigurado`.
3. Faça um agendamento pelo site → evento na agenda **Lá no Pet** + e-mail.

---

## Alternativa mais simples (só leitura, sem instalar nada)

Se você **só quer que a agenda bloqueie o site** (sem os agendamentos irem para o
Google automaticamente):

1. Deixe a agenda de atendimentos **pública**: Configurações da agenda →
   **Permissões de acesso** → marque "Disponibilizar publicamente".
2. Pegue uma **chave de API** gratuita em
   <https://console.cloud.google.com/apis/credentials> (criar projeto → Criar
   credenciais → Chave de API) e **restrinja** a chave a "Google Calendar API" e ao
   domínio do seu site.
3. Me envie o **ID da agenda pública** + a **chave** que eu adapto o `script.js`
   para ler direto (`https://www.googleapis.com/calendar/v3/...`), sem Apps Script.

Nesse modo, os agendamentos do site continuam com o botão
**"Adicionar à minha Agenda do Google"** (um clique) na confirmação e na área
"Minha conta".

---

## O que me mandar para eu testar de ponta a ponta

- A **URL do app da Web** (Passo 2) e o **token** que você escolheu, **ou**
- (modo leitura) o **ID da agenda pública** + a **chave de API**.

Não me mande senha da sua conta Google — não é necessário em nenhum dos modos.
