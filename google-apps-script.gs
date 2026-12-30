/* ============================================================
   Lá no Pet - Banheteria
   Ponte GRATUITA entre o site e a sua Agenda do Google.

   Isto NÃO faz parte do site. É um "App da Web" do Google
   Apps Script (script.google.com) que roda na SUA conta Google.
   Não usa servidor, não usa chave secreta de API e não expõe senha.

   O que ele faz:
     • GET  ?action=busy&date=AAAA-MM-DD
         -> devolve os compromissos daquele dia (para o site bloquear horários)
     • POST { action:'create', ... }
         -> cria um evento na sua agenda quando alguém agenda pelo site
         -> e ENVIA E-MAIL para você (proprietário) e para o cliente
     • POST { action:'cancel', eventId:'...' }
         -> apaga o evento quando o agendamento é cancelado

   Passo a passo de instalação: veja GOOGLE-AGENDA-SETUP.md
   ============================================================ */

// ----------------- CONFIGURAÇÃO -----------------

// Serve para você conferir, pelo ?action=config, se a versão publicada é esta.
var VERSAO = 'v5-firebase-auth-firestore';

// 'primary' = sua agenda principal.
// Ou o ID de uma agenda dedicada (Agenda do Google > Configurações da agenda >
// "Integrar agenda" > "ID da agenda", algo como ...@group.calendar.google.com).
var CALENDAR_ID = 'primary';

var TIMEZONE = 'America/Sao_Paulo';

// O e-mail do dono fica em Script Properties (chave OWNER_EMAIL), não no código público.
// Enviar também um e-mail de "recebemos seu pedido" para o cliente?
var SEND_CLIENT_EMAIL = false;
// Dados da loja usados nos e-mails.
var SHOP_NAME = 'Lá no Pet - Banheteria';
var SHOP_PHONE = '5511960200886';     // WhatsApp da loja (só números, com 55)
var SHOP_ADDRESS = 'Avenida dos Ingás, 298 - Polvilho, Portal Ipês III, Cajamar - SP';

// Horário de funcionamento (usado só para arrumar eventos que "encostam" no limite).
var HORARIO_ABRE = '08:00';
var HORARIO_FECHA = '18:30';

// -----------------------------------------------

function doGet(e) {
  var action = (e && e.parameter && e.parameter.action) || '';
  if (action === 'busy') return json_(getBusy_(e.parameter.date));
  if (action === 'config') return json_(diagnostico_());
  return json_({ ok: true, msg: 'Lá no Pet - agenda API no ar', versao: VERSAO });
}

/* Diagnóstico: abra a URL do app da web com ?action=config no navegador.
   Mostra QUAL agenda está sendo usada e se o e-mail está configurado. */
function diagnostico_() {
  var cal = getCalendar_();
  var idProcurado = CALENDAR_ID;
  var achou = true;
  if (idProcurado && idProcurado !== 'primary') {
    achou = !!CalendarApp.getCalendarById(idProcurado);
  }
  return {
    ok: true,
    versao: VERSAO,
    calendarIdEncontrado: achou,
    ownerEmailConfigurado: !!ownerEmail_(),
    enviaEmailParaCliente: !!SEND_CLIENT_EMAIL,
    emailsRestantesHoje: MailApp.getRemainingDailyQuota(),
  };
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'JSON inválido' }); }
  try {
    var uid = verifyFirebaseToken_(body.firebaseIdToken);
    if (body.action === 'create') return json_(createEvent_(bookingContext_(body.bookingId, uid, body.firebaseIdToken)));
    if (body.action === 'cancel') {
      var booking = bookingContext_(body.bookingId, uid, body.firebaseIdToken);
      booking.eventId = booking.gcalEventId || '';
      booking.motivo = String(body.motivo || '');
      return json_(cancelEvent_(booking));
    }
    return json_({ ok: false, error: 'ação desconhecida' });
  } catch (err) {
    Logger.log('Falha na chamada autenticada: ' + err);
    return json_({ ok: false, error: String(err.message || err) });
  }
}

// Valida o token de sessão no Firebase e lê os documentos com as regras do usuário.
function verifyFirebaseToken_(idToken) {
  if (!idToken) throw new Error('Sessão Firebase ausente. Entre novamente.');
  var response = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=AIzaSyANJZmf7wdhOUBeOHkv7jGJoOiX9ymyoEo', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: idToken }), muteHttpExceptions: true,
  });
  var data = JSON.parse(response.getContentText() || '{}');
  if (response.getResponseCode() !== 200 || !data.users || !data.users.length) throw new Error('Sessão Firebase inválida ou expirada. Entre novamente.');
  return data.users[0].localId;
}

function firestoreDocument_(collection, id, idToken) {
  if (!id) throw new Error('Documento ausente: ' + collection);
  var url = 'https://firestore.googleapis.com/v1/projects/ladopet-ce76e/databases/(default)/documents/' + collection + '/' + encodeURIComponent(id);
  var response = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + idToken }, muteHttpExceptions: true });
  var data = JSON.parse(response.getContentText() || '{}');
  if (response.getResponseCode() !== 200) throw new Error('Firestore não autorizou leitura de ' + collection + ': ' + (data.error && data.error.message || response.getResponseCode()));
  return decodeFirestoreFields_(data.fields || {});
}

function decodeFirestoreFields_(fields) {
  var result = {};
  Object.keys(fields).forEach(function (key) {
    var value = fields[key];
    if ('stringValue' in value) result[key] = value.stringValue;
    else if ('integerValue' in value) result[key] = Number(value.integerValue);
    else if ('doubleValue' in value) result[key] = Number(value.doubleValue);
    else if ('booleanValue' in value) result[key] = value.booleanValue;
    else if ('timestampValue' in value) result[key] = value.timestampValue;
    else if ('nullValue' in value) result[key] = null;
    else if (value.mapValue) result[key] = decodeFirestoreFields_(value.mapValue.fields || {});
    else if (value.arrayValue) result[key] = (value.arrayValue.values || []).map(function (item) { return decodeFirestoreFields_({ value: item }).value; });
  });
  return result;
}

function bookingContext_(bookingId, uid, idToken) {
  var booking = firestoreDocument_('agendamentos', bookingId, idToken);
  if (booking.userId !== uid) throw new Error('Agendamento não pertence à conta autenticada.');
  var profile = firestoreDocument_('usuarios', uid, idToken);
  var pet = firestoreDocument_('pets', booking.dogId, idToken);
  if (pet.ownerId !== uid) throw new Error('Pet não pertence à conta autenticada.');
  return Object.assign({}, booking, {
    id: bookingId,
    userName: profile.name || '', userEmail: profile.email || '', userPhone: profile.phone || '',
    petSpecies: pet.species || '', petBreed: pet.breed || '', petSize: pet.size || '', petCoat: pet.coat || '',
    petSex: pet.sex || '', petAge: pet.age || '', petWeight: pet.weight || '', petNotes: pet.notes || '',
  });
}

function ownerEmail_() {
  var properties = PropertiesService.getScriptProperties();
  var email = properties.getProperty('OWNER_EMAIL') || '';
  if (email) return email;
  try {
    email = Session.getEffectiveUser().getEmail() || '';
    if (email) properties.setProperty('OWNER_EMAIL', email);
  } catch (err) { Logger.log('Não consegui detectar e salvar o e-mail do dono: ' + err); }
  return email;
}

// ---------- Consulta de compromissos do dia ----------

function getBusy_(dateStr) {
  if (!dateStr) return { ok: false, error: 'data ausente' };
  var cal = getCalendar_();
  var dayStart = new Date(dateStr + 'T00:00:00');
  var dayEnd = new Date(dateStr + 'T23:59:59');

  var events = cal.getEvents(dayStart, dayEnd);
  var busy = events
    .filter(function (ev) { return ev.getMyStatus() !== CalendarApp.GuestStatus.NO; })
    .map(function (ev) {
      var allDay = ev.isAllDayEvent();
      return {
        allDay: allDay,
        start: allDay ? '00:00' : fmt_(ev.getStartTime()),
        end: allDay ? '23:59' : fmt_(ev.getEndTime()),
      };
    });

  return { ok: true, date: dateStr, busy: busy };
}

// ---------- Criação de evento a partir do site ----------

function createEvent_(b) {
  if (!b.date || !b.time) return { ok: false, error: 'data/hora ausente' };

  var cal = getCalendar_();
  var start = new Date(b.date + 'T' + b.time + ':00');
  var minutos = Number(b.duration) || 60;
  var end = new Date(start.getTime() + minutos * 60000);

  // Não deixa marcar em cima de outro compromisso.
  var conflitos = cal.getEvents(start, end).filter(function (ev) {
    return ev.getMyStatus() !== CalendarApp.GuestStatus.NO;
  });
  if (conflitos.length > 0) return { ok: false, error: 'horário ocupado' };

  var titulo = (b.serviceName || 'Atendimento') + ' - ' + (b.dogName || 'Pet');
  var descricao =
    'Agendado pelo site da ' + SHOP_NAME + '.\n\n' +
    'TUTOR\n' +
    'Nome: ' + (b.userName || '-') + '\n' +
    'WhatsApp: ' + (b.userPhone || '-') + '\n' +
    'E-mail: ' + (b.userEmail || '-') + '\n\n' +
    'PET\n' +
    'Nome: ' + (b.dogName || '-') + '\n' +
    'Espécie: ' + (b.petSpecies || '-') + '\n' +
    'Raça: ' + (b.petBreed || '-') + '\n' +
    'Porte: ' + (b.petSize || '-') + '  |  Pelagem: ' + (b.petCoat || '-') + '\n' +
    'Sexo: ' + (b.petSex || '-') + '  |  Idade: ' + (b.petAge || '-') + '  |  Peso: ' + (b.petWeight || '-') + '\n' +
    'Observações: ' + (b.petNotes || '-');

  var ev = cal.createEvent(titulo, start, end, {
    description: descricao,
    location: b.location || SHOP_ADDRESS,
  });

  // E-mails (não travam o agendamento se falharem, mas o status volta na resposta).
  var emailStatus = 'nao-configurado';
  var emailErro = '';
  try {
    if (ownerEmail_()) { enviarEmails_(b); emailStatus = 'enviado'; }
  } catch (err) {
    emailStatus = 'erro';
    emailErro = String(err);
    Logger.log('Falha ao enviar e-mail: ' + err);
  }

  return {
    ok: true,
    eventId: ev.getId(),
    agenda: cal.getName(),
    email: emailStatus,
    emailErro: emailErro,
  };
}

// ---------- E-mails de novo agendamento ----------

function enviarEmails_(b) {
  var quando = formatarQuando_(b.date, b.time);
  var petHtml = montarPetHtml_(b);

  // ----- Proprietário -----
  if (ownerEmail_()) {
    var textoWa =
      'Olá ' + primeiroNome_(b.userName) + '! Aqui é da ' + SHOP_NAME + '. ' +
      'Recebi seu agendamento de ' + (b.serviceName || 'atendimento') + ' para ' + (b.dogName || 'seu pet') +
      ' em ' + quando + '. Podemos confirmar?';
    var linkWaCliente = waLink_(b.userPhone, textoWa);

    var htmlDono =
      '<div style="font-family:Arial,Helvetica,sans-serif;color:#2B2A28;max-width:560px">' +
      '<h2 style="margin:0 0 4px">Novo agendamento pelo site 🐾</h2>' +
      '<p style="font-size:16px;margin:0 0 16px"><b>' + esc_(b.serviceName) + '</b> — ' + esc_(quando) + '</p>' +
      (linkWaCliente
        ? '<p><a href="' + linkWaCliente + '" style="display:inline-block;background:#1FA855;color:#fff;' +
          'padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">' +
          '💬 Chamar ' + esc_(primeiroNome_(b.userName)) + ' no WhatsApp e confirmar</a></p>'
        : '<p style="color:#a53b2e"><b>O cliente não informou WhatsApp.</b> E-mail: ' + esc_(b.userEmail || '-') + '</p>') +
      '<h3 style="margin:20px 0 6px">Cliente</h3>' +
      linhaHtml_('Nome', b.userName) +
      linhaHtml_('WhatsApp', b.userPhone) +
      linhaHtml_('E-mail', b.userEmail) +
      '<h3 style="margin:20px 0 6px">Pet</h3>' + petHtml +
      '<h3 style="margin:20px 0 6px">Atendimento</h3>' +
      linhaHtml_('Serviço', b.serviceName) +
      linhaHtml_('Data e hora', quando) +
      linhaHtml_('Duração', (b.duration || 60) + ' min') +
      linhaHtml_('Valor (a partir de)', b.price ? ('R$ ' + b.price + ',00') : '') +
      '<p style="color:#999;font-size:12px;margin-top:18px">Evento também criado na sua Agenda do Google.</p>' +
      '</div>';

    MailApp.sendEmail({
      to: ownerEmail_(),
      subject: '🐾 Novo agendamento: ' + (b.serviceName || '') + ' - ' + (b.dogName || '') + ' (' + quando + ')',
      htmlBody: htmlDono,
      name: SHOP_NAME,
      replyTo: b.userEmail || ownerEmail_(),
    });
  }

  // ----- Cliente -----
  if (SEND_CLIENT_EMAIL && b.userEmail) {
    var htmlCliente =
      '<div style="font-family:Arial,Helvetica,sans-serif;color:#2B2A28;max-width:560px">' +
      '<h2 style="margin:0 0 8px">Recebemos seu agendamento! 🐾</h2>' +
      '<p>Oi, ' + esc_(primeiroNome_(b.userName)) + '! Seu pedido de agendamento na <b>' + SHOP_NAME +
      '</b> chegou certinho.</p>' +
      '<h3 style="margin:18px 0 6px">Resumo</h3>' +
      linhaHtml_('Serviço', b.serviceName) +
      linhaHtml_('Pet', b.dogName) +
      linhaHtml_('Data e hora', quando) +
      linhaHtml_('Local', SHOP_ADDRESS) +
      '<p style="background:#F6E4E1;padding:12px 16px;border-radius:10px;margin-top:16px">' +
      '<b>Importante:</b> este horário ainda passa por uma <b>confirmação</b>. ' +
      'Em breve entramos em contato pelo WhatsApp para confirmar tudo com você.</p>' +
      '<p>Precisa remarcar ou tem alguma dúvida? Fale com a gente: ' +
      '<a href="' + waLink_(SHOP_PHONE, '') + '">' + formatarTel_(SHOP_PHONE) + '</a>.</p>' +
      '<p style="margin-top:18px">Até logo!<br><b>Equipe ' + SHOP_NAME + '</b></p>' +
      '</div>';

    MailApp.sendEmail({
      to: b.userEmail,
      subject: 'Recebemos seu agendamento na ' + SHOP_NAME + ' 🐾',
      htmlBody: htmlCliente,
      name: SHOP_NAME,
    });
  }
}

// ---------- Cancelamento ----------

function cancelEvent_(b) {
  var apagou = false;
  var erro = '';

  if (b.eventId) {
    try {
      var cal = getCalendar_();
      var ev = cal.getEventById(b.eventId);
      if (ev) { ev.deleteEvent(); apagou = true; }
    } catch (err) {
      erro = String(err);
    }
  }

  // Avisa o proprietário do cancelamento, com a justificativa do cliente.
  // (Só manda se vieram os dados do agendamento — evita e-mail vazio.)
  var emailStatus = 'nao-configurado';
  try {
    if (ownerEmail_() && b.date && b.time) { enviarEmailCancelamento_(b); emailStatus = 'enviado'; }
    else if (!b.date) emailStatus = 'sem-dados';
  } catch (err2) {
    emailStatus = 'erro';
    Logger.log('Falha ao enviar e-mail de cancelamento: ' + err2);
  }

  return { ok: true, eventoApagado: apagou, erro: erro, email: emailStatus };
}

// ---------- E-mail de CANCELAMENTO ----------

function enviarEmailCancelamento_(b) {
  var quando = formatarQuando_(b.date, b.time);
  var motivo = (b.motivo || '').trim() || '(o cliente não escreveu um motivo)';

  var textoWa =
    'Olá ' + primeiroNome_(b.userName) + '! Aqui é da ' + SHOP_NAME + '. ' +
    'Vi que você cancelou o ' + (b.serviceName || 'atendimento') + ' de ' + (b.dogName || 'seu pet') +
    ' que estava marcado para ' + quando + '. Quer que eu remarque para outro dia?';
  var linkWaCliente = waLink_(b.userPhone, textoWa);

  var htmlDono =
    '<div style="font-family:Arial,Helvetica,sans-serif;color:#2B2A28;max-width:560px">' +
    '<h2 style="margin:0 0 4px;color:#a53b2e">Agendamento cancelado ❌</h2>' +
    '<p style="font-size:16px;margin:0 0 16px">' +
    '<b>' + esc_(b.serviceName) + '</b> — ' + esc_(quando) + ' — <b>' + esc_(b.dogName) + '</b></p>' +

    '<div style="background:#F6E4E1;border-radius:10px;padding:14px 18px;margin:0 0 18px">' +
    '<div style="font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#8a3423">' +
    'Justificativa do cliente</div>' +
    '<div style="font-size:15px;margin-top:6px">' + esc_(motivo) + '</div>' +
    '</div>' +

    (linkWaCliente
      ? '<p><a href="' + linkWaCliente + '" style="display:inline-block;background:#1FA855;color:#fff;' +
        'padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">' +
        '💬 Falar com ' + esc_(primeiroNome_(b.userName)) + ' no WhatsApp e remarcar</a></p>'
      : '<p style="color:#a53b2e"><b>O cliente não informou WhatsApp.</b> E-mail: ' +
        esc_(b.userEmail || '-') + '</p>') +

    '<h3 style="margin:20px 0 6px">Cliente</h3>' +
    linhaHtml_('Nome', b.userName) +
    linhaHtml_('WhatsApp', b.userPhone) +
    linhaHtml_('E-mail', b.userEmail) +
    '<h3 style="margin:20px 0 6px">Atendimento cancelado</h3>' +
    linhaHtml_('Serviço', b.serviceName) +
    linhaHtml_('Pet', b.dogName) +
    linhaHtml_('Data e hora', quando) +
    linhaHtml_('Duração', (b.duration || 60) + ' min') +
    linhaHtml_('Valor', b.price ? ('R$ ' + b.price + ',00') : '') +
    '<p style="color:#999;font-size:12px;margin-top:18px">' +
    'O horário voltou a ficar livre no site e o evento foi removido da agenda.</p>' +
    '</div>';

  MailApp.sendEmail({
    to: ownerEmail_(),
    subject: '❌ Cancelamento: ' + (b.serviceName || '') + ' - ' + (b.dogName || '') + ' (' + quando + ')',
    htmlBody: htmlDono,
    name: SHOP_NAME,
    replyTo: b.userEmail || ownerEmail_(),
  });

  // Confirmação curta para o cliente.
  if (SEND_CLIENT_EMAIL && b.userEmail) {
    var htmlCliente =
      '<div style="font-family:Arial,Helvetica,sans-serif;color:#2B2A28;max-width:560px">' +
      '<h2 style="margin:0 0 8px">Cancelamento registrado</h2>' +
      '<p>Oi, ' + esc_(primeiroNome_(b.userName)) + '! Cancelamos o horário abaixo, conforme você pediu:</p>' +
      linhaHtml_('Serviço', b.serviceName) +
      linhaHtml_('Pet', b.dogName) +
      linhaHtml_('Data e hora', quando) +
      '<p style="margin-top:16px">Quando quiser remarcar é só voltar ao site ou falar com a gente no ' +
      '<a href="' + waLink_(SHOP_PHONE, '') + '">WhatsApp ' + formatarTel_(SHOP_PHONE) + '</a>.</p>' +
      '<p style="margin-top:16px">Até a próxima! 🐾<br><b>Equipe ' + SHOP_NAME + '</b></p>' +
      '</div>';

    MailApp.sendEmail({
      to: b.userEmail,
      subject: 'Cancelamento registrado - ' + SHOP_NAME,
      htmlBody: htmlCliente,
      name: SHOP_NAME,
    });
  }
}

// ---------- Utilitários ----------

function getCalendar_() {
  if (CALENDAR_ID && CALENDAR_ID !== 'primary') {
    var cal = CalendarApp.getCalendarById(CALENDAR_ID);
    if (cal) return cal;
    Logger.log('AVISO: CALENDAR_ID "' + CALENDAR_ID + '" não encontrado. ' +
      'Usando a agenda principal. Rode LISTAR_MINHAS_AGENDAS para pegar o ID certo.');
  }
  return CalendarApp.getDefaultCalendar();
}

function fmt_(d) {
  return Utilities.formatDate(d, TIMEZONE, 'HH:mm');
}

// ---- helpers de e-mail ----

function linhaHtml_(rotulo, valor) {
  if (valor === undefined || valor === null || valor === '') return '';
  return '<p style="margin:3px 0"><b>' + esc_(rotulo) + ':</b> ' + esc_(String(valor)) + '</p>';
}

function montarPetHtml_(b) {
  return linhaHtml_('Nome', b.dogName) +
    linhaHtml_('Espécie', b.petSpecies) +
    linhaHtml_('Raça', b.petBreed) +
    linhaHtml_('Porte', b.petSize) +
    linhaHtml_('Pelagem', b.petCoat) +
    linhaHtml_('Sexo', b.petSex) +
    linhaHtml_('Idade', b.petAge ? (b.petAge + ' ano(s)') : '') +
    linhaHtml_('Peso', b.petWeight ? (b.petWeight + ' kg') : '') +
    linhaHtml_('Observações', b.petNotes);
}

function waLink_(phone, texto) {
  var d = String(phone || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length <= 11) d = '55' + d;            // adiciona DDI Brasil se faltar
  return 'https://wa.me/' + d + (texto ? ('?text=' + encodeURIComponent(texto)) : '');
}

function formatarTel_(phone) {
  var d = String(phone || '').replace(/\D/g, '').replace(/^55/, '');
  if (d.length === 11) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
  if (d.length === 10) return '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
  return phone;
}

function formatarQuando_(dateStr, timeStr) {
  var p = String(dateStr).split('-');
  return (p[2] || '') + '/' + (p[1] || '') + '/' + (p[0] || '') + ' às ' + timeStr;
}

function primeiroNome_(nome) {
  var n = String(nome || '').trim().split(/\s+/)[0];
  return n || 'tutor(a)';
}

function esc_(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ============================================================
   FUNÇÕES DE AJUDA — rode dentro do editor do Apps Script
   (escolha a função no menu suspenso do topo e clique em "Executar";
    o resultado aparece em "Registro de execução" / Logs)
   ============================================================ */

/* 1) Descobre o ID da sua agenda "Lá no Pet".
      Copie o ID que aparecer e cole em CALENDAR_ID lá em cima. */
function LISTAR_MINHAS_AGENDAS() {
  var cals = CalendarApp.getAllCalendars();
  var linhas = ['--- SUAS AGENDAS (nome  =>  ID) ---'];
  for (var i = 0; i < cals.length; i++) {
    linhas.push(cals[i].getName() + '   =>   ' + cals[i].getId());
  }
  linhas.push('-----------------------------------');
  linhas.push('Agenda em uso agora: ' + getCalendar_().getName());
  Logger.log(linhas.join('\n'));
  return linhas.join('\n');
}

/* 2) Confere a configuração e manda um e-mail de teste para OWNER_EMAIL. */
function TESTAR_EMAIL() {
  var ownerEmail = ownerEmail_();
  if (!ownerEmail) {
    Logger.log('OWNER_EMAIL está ausente nas Script Properties.');
    return 'OWNER_EMAIL vazio';
  }
  var hoje = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
  enviarEmails_({
    date: hoje, time: '15:00', duration: 90, price: 110,
    serviceName: 'Banho + Tosa (TESTE)',
    dogName: 'Bidu', petSpecies: 'Cachorro', petBreed: 'Shih Tzu',
    petSize: 'Pequeno', petCoat: 'Longa', petSex: 'Macho',
    petAge: '4', petWeight: '6.5', petNotes: 'Tem medo de secador',
    userName: 'Cliente de Teste', userPhone: '11987654321',
    userEmail: '', // vazio de propósito: não incomoda ninguém no teste
  });
  Logger.log('E-mail de teste enviado para ' + ownerEmail +
    '. Restam ' + MailApp.getRemainingDailyQuota() + ' e-mails hoje.');
  return 'ok';
}

// Execute uma vez no editor, usando a conta que deve receber os avisos.
function CONFIGURAR_EMAIL_PROPRIETARIO() {
  var email = Session.getEffectiveUser().getEmail();
  if (!email) throw new Error('Não consegui detectar o e-mail da conta executora.');
  PropertiesService.getScriptProperties().setProperty('OWNER_EMAIL', email);
  Logger.log('OWNER_EMAIL configurado para ' + email);
  return email;
}

/* 3) Mostra a configuração atual (mesma coisa do ?action=config). */
function VER_CONFIGURACAO() {
  var d = diagnostico_();
  Logger.log(JSON.stringify(d, null, 2));
  return d;
}

/* 4) Teste rápido da leitura da agenda de hoje. */
function testar_() {
  var hoje = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
  Logger.log(getBusy_(hoje));
}
