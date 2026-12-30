# Agenda do Google

O agendamento do site é salvo no Firestore e, com o Apps Script ativo, também vira um evento na Agenda do Google. O evento mostra serviço e pet no título. A descrição contém nome e WhatsApp do tutor, e-mail, data, horário, duração e dados cadastrados do pet. A criação do agendamento não envia e-mail.

## Configurar

1. Abra o projeto Apps Script vinculado à conta Google da loja.
2. Cole o conteúdo de [`google-apps-script.gs`](google-apps-script.gs) no arquivo do script.
3. No projeto privado do Apps Script, ajuste `CALENDAR_ID` para o ID copiado em **Configurações → Integrar agenda**. O arquivo público usa `primary` como exemplo e não inclui o identificador privado da agenda.
4. Publique como **App da Web**, executando como sua conta e permitindo acesso a qualquer pessoa.
5. Copie a URL `/exec` para `AGENDA.appsScriptUrl` no `script.js` e deixe `AGENDA.modo` como `'google'`.
6. Em **Implantar → Gerenciar implantações**, edite a implantação existente, escolha **Nova versão** e publique.

O site envia o ID do agendamento e um token Firebase temporário. O Apps Script valida esse token e busca o agendamento, o tutor e o pet no Firestore antes de criar o evento. O número do WhatsApp vem do perfil do tutor; peça ao cliente para preencher esse campo em **Minha conta**.

## Conferir

Faça um agendamento de teste no site. O evento deve aparecer na agenda configurada com os dados do tutor e do pet na descrição. Compromissos existentes na Agenda do Google também bloqueiam horários no site.
