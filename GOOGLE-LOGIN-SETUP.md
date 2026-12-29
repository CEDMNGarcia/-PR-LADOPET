# Botão "Entrar com Google" (grátis, sem servidor)

O site já tem o botão pronto — ele só **aparece** depois que você criar um
"ID do cliente" gratuito no Google e colar no `script.js`.

> É seguro colocar esse ID no código: o **ID do cliente é público** por natureza
> (aparece na URL de login de qualquer site). Não existe segredo aqui.

---

## Passo 1 — Criar o ID do cliente

1. Acesse <https://console.cloud.google.com/apis/credentials>
   (faça login com a conta da Lá no Pet).
2. Se pedir para criar um projeto, crie um (nome: "Lá no Pet").
3. Clique em **Criar credenciais → ID do cliente OAuth**.
4. Se aparecer "Configurar tela de consentimento":
   - Tipo de usuário: **Externo** → Criar
   - Preencha nome do app ("Lá no Pet"), e-mail de suporte e e-mail do
     desenvolvedor. Salve e continue até o fim (pode deixar o resto em branco).
   - Em "Público", clique em **Publicar app** (senão só você consegue entrar).
5. Volte em **Criar credenciais → ID do cliente OAuth**:
   - **Tipo de aplicativo:** Aplicativo da Web
   - **Nome:** Lá no Pet - site
   - **Origens JavaScript autorizadas** → adicione (uma por linha):
     - `http://localhost:8080` (ou a porta que você usa para testar)
     - `https://SEUSITE.netlify.app` (o endereço real depois de publicar)
     - se tiver domínio próprio: `https://www.lanopet.com.br`
   - **NÃO** precisa preencher "URIs de redirecionamento".
6. Clique em **Criar** e copie o **ID do cliente**
   (termina em `.apps.googleusercontent.com`).

## Passo 2 — Colar no site

No `script.js`, perto do topo, no bloco `const AUTH = { ... }`:

```js
const AUTH = {
  googleClientId: '123456789-abcdef.apps.googleusercontent.com', // <— cole aqui
};
```

Salve e publique. O botão **"Continuar com o Google"** aparece automaticamente
nas telas de **Criar conta** e **Entrar**.

## Como funciona

- Ao entrar com o Google, o site cria a conta usando **nome, e-mail e foto** do
  Google — **sem senha**.
- O **WhatsApp** fica em branco; o site sugere completar em **"Minha conta"**
  (importante para o contato do agendamento).
- Se já existir uma conta com aquele e-mail (criada por e-mail/senha), o Google
  só faz o login nela.

## Observação de segurança (modo demonstração)

Sem um servidor, o site confia no token do Google sem validá-lo no backend — é o
mesmo nível de segurança do login por e-mail/senha atual (guardado no navegador).
Para produção de verdade, valide o token em um backend (Netlify Functions,
Supabase, Firebase Auth etc.).

## Erros comuns

| Mensagem | Causa | Solução |
|---|---|---|
| `origin is not allowed` / botão não abre | o endereço do site não está em "Origens JavaScript autorizadas" | adicione o endereço exato (com `https://`, sem barra no final) |
| `Acesso bloqueado: app não verificado` | tela de consentimento em modo "Teste" | em "Público", clique em **Publicar app** |
| Botão não aparece | `googleClientId` vazio ou errado | confira se colou o ID completo terminando em `.apps.googleusercontent.com` |
