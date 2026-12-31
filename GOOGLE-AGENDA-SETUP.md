# Agenda do Google

O agendamento do site é salvo no Firestore e vira um evento na Agenda do Google. Após criar o evento, o Apps Script envia ao dono um e-mail com os dados da reserva, do tutor e do pet.

## Configurar

1. Abra o projeto Apps Script vinculado à conta Google da loja.
2. Cole o conteúdo de [`google-apps-script.gs`](google-apps-script.gs) no arquivo do script e o de [`appsscript.json`](appsscript.json) no manifesto do projeto.
3. No projeto privado do Apps Script, ajuste `CALENDAR_ID` para o ID copiado em **Configurações → Integrar agenda**. O arquivo público usa `primary` como exemplo e não inclui o identificador privado da agenda.
4. Publique como **App da Web**, executando como sua conta e permitindo acesso a qualquer pessoa.
5. Copie a URL `/exec` para `AGENDA.appsScriptUrl` no `script.js` e deixe `AGENDA.modo` como `'google'`.
6. Em **Implantar → Gerenciar implantações**, edite a implantação existente, escolha **Nova versão** e publique.
7. No editor, execute `AUTORIZAR_INTEGRACOES` e aceite a permissão de envio de e-mail. Nas **Propriedades do script**, configure `OWNER_EMAIL` se quiser receber os avisos em um endereço diferente do da conta que publica o script.

O site envia o ID do agendamento e um token Firebase temporário. O Apps Script valida esse token e busca o agendamento e o pet no Firestore. O número do WhatsApp vem do perfil do tutor; peça ao cliente para preencher esse campo em **Minha conta**. Se o aviso por e-mail falhar, o evento permanece na agenda e a falha aparece nos registros do Apps Script.

Ao solicitar a exclusão da conta, o site cancela somente as reservas confirmadas que ainda vão começar e envia um aviso ao dono para cada cancelamento. Se o cancelamento ou o aviso falhar, a conta é mantida para permitir nova tentativa. Eventos anteriores permanecem na agenda.

## Conferir

Faça um agendamento de teste no site. Confira o evento na agenda configurada e o aviso na caixa de entrada ou no spam. Compromissos existentes na Agenda do Google também bloqueiam horários no site.
