# Firebase do Lá no Pet

O site usa Firebase Authentication para cadastro/login e Cloud Firestore para perfis, pets, horários reservados e agendamentos. Nenhuma senha ou dado de agendamento é salvo em `localStorage`.

## Ativar no projeto `ladopet-ce76e`

1. No Firebase Console, abra **Authentication → Sign-in method** e habilite **E-mail/senha** e **Google**. Para o Google, escolha um e-mail de suporte e salve. Os botões do site usam o provedor Firebase, sem ID OAuth separado no código.
2. Abra **Firestore Database** e crie o banco (modo de produção, região próxima dos clientes).
3. Publique as regras deste repositório em **Firestore Database → Rules**. Também dá para publicar com Firebase CLI, dentro desta pasta: `firebase deploy --only firestore:rules --project ladopet-ce76e`.
4. Em **Authentication → Settings → Authorized domains**, inclua o domínio onde o site será hospedado e `localhost` para desenvolvimento.
5. Sirva o site por HTTP/HTTPS. Abrir `index.html` direto como `file://` não é suportado pelo Firebase Auth.

O Firestore cria automaticamente as coleções `usuarios`, `pets`, `agendamentos` e `horarios_reservados` quando o primeiro documento for salvo. Os dados antigos que só existiam no navegador não são enviados automaticamente; cada cliente deverá criar uma conta Firebase e cadastrar novamente seus dados.

## Modelo de dados

- `usuarios/{uid}`: nome, e-mail, telefone e metadados de perfil.
- `pets/{petId}`: dados do pet e `ownerId`.
- `agendamentos/{bookingId}`: serviço, pet, data, horário, status e `userId`.
- `horarios_reservados/{YYYY-MM-DD_HH-MM}`: bloqueio técnico contendo só data, hora, `ownerId` e ID do agendamento. A reserva do horário e a criação do agendamento usam uma transação Firestore.

As regras limitam perfis, pets e agendamentos ao usuário autenticado. A coleção de horários permite leitura pública para que visitantes vejam disponibilidade antes do login; ela não guarda nome, telefone ou e-mail.
