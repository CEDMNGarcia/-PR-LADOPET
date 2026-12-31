/* Lá no Pet — Firebase + Google Calendar
 * Cole este arquivo no Apps Script privado do negócio.
 * Antes de publicar, troque CALENDAR_ID pelo ID da agenda do cliente.
 */

const VERSION = 'v8-email-diagnostics';
const FIREBASE_PROJECT_ID = 'ladopet-ce76e';
const FIREBASE_API_KEY = 'AIzaSyANJZmf7wdhOUBeOHkv7jGJoOiX9ymyoEo';
const CALENDAR_ID = 'primary'; // ou o ID da agenda da loja
const TIMEZONE = 'America/Sao_Paulo';
const SHOP_NAME = 'Lá no Pet';
const SHOP_ADDRESS = 'Avenida dos Ingás, 298 - Polvilho, Portal Ipês III, Cajamar - SP';

function doGet(e) {
  const action = e && e.parameter ? e.parameter.action : '';

  try {
    if (action === 'busy') {
      return json_(getBusy_(String(e.parameter.date || '')));
    }

    if (action === 'config') {
      return json_(diagnostico_());
    }

    return json_({
      ok: true,
      version: VERSION,
      message: 'Agenda API ativa',
    });
  } catch (error) {
    return json_({
      ok: false,
      error: error.message || String(error),
    });
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      throw new Error('Corpo da solicitação vazio.');
    }

    const body = JSON.parse(e.postData.contents);
    const uid = verifyFirebaseToken_(body.firebaseIdToken);

    if (body.action === 'create') {
      const booking = bookingContext_(
        body.bookingId,
        uid,
        body.firebaseIdToken
      );
      return json_(createEvent_(booking));
    }

    if (body.action === 'cancel-account-deletion') {
      if (!body.bookingId) throw new Error('ID do agendamento ausente.');
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(30000)) return json_({ ok: false, stage: 'busy' });
      try {
        const booking = firestoreDocument_('agendamentos', body.bookingId, body.firebaseIdToken);
        if (booking.userId !== uid) throw new Error('Agendamento não pertence à conta autenticada.');
        booking.id = body.bookingId;
        return json_(cancelForAccountDeletion_(booking, body.firebaseIdToken));
      } catch (error) {
        Logger.log('Falha ao processar a reserva na exclusão: ' + error.message);
        return json_({ ok: false, stage: 'booking' });
      } finally {
        lock.releaseLock();
      }
    }

    if (body.action === 'cancel') {
      const booking = bookingContext_(
        body.bookingId,
        uid,
        body.firebaseIdToken
      );
      booking.eventId = booking.gcalEventId || '';
      return json_(cancelEvent_(booking));
    }

    throw new Error('Ação desconhecida.');
  } catch (error) {
    Logger.log('Falha na integração: ' + (error.stack || error));
    return json_({
      ok: false,
      error: error.message || String(error),
    });
  }
}

// Execute uma vez no editor para autorizar Calendar e chamadas externas.
function AUTORIZAR_INTEGRACOES() {
  UrlFetchApp.fetch('https://www.googleapis.com', {
    muteHttpExceptions: true,
  });

  const calendar = getCalendar_();
  const emailQuota = MailApp.getRemainingDailyQuota();
  Logger.log('Autorizado. Agenda: ' + calendar.getName() + '. Cota de destinatários: ' + emailQuota +
    '. Destinatário dos avisos: ' + resolverEmailDono_());
  return 'Autorizado: ' + calendar.getName();
}

function resolverEmailDono_() {
  const configured = PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL');
  const email = String(configured || Session.getEffectiveUser().getEmail() || '').trim();
  if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) {
    throw new Error('OWNER_EMAIL_INVALID');
  }
  return email;
}

function tipoFalhaEmail_(error) {
  const message = String(error && error.message || error).toLowerCase();
  if (/owner_email_invalid|invalid email|invalid recipient|endereço.*inválido|e-mail.*inválido/.test(message)) return 'recipient';
  if (/quota|limit exceeded|cota|limite|too many/.test(message)) return 'quota';
  if (/authoriz|permission|permiss|autoriz|scope/.test(message)) return 'authorization';
  return 'other';
}

function diagnostico_() {
  const calendar = getCalendar_();

  return {
    ok: true,
    version: VERSION,
    agendaEmUso: calendar.getName(),
    calendarIdEncontrado: true,
  };
}

function verifyFirebaseToken_(idToken) {
  return lookupFirebaseUser_(idToken).localId;
}

function lookupFirebaseUser_(idToken) {
  if (!idToken) {
    throw new Error('Token Firebase ausente. Entre novamente no site.');
  }

  const response = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' +
      encodeURIComponent(FIREBASE_API_KEY),
    {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ idToken: idToken }),
      muteHttpExceptions: true,
    }
  );

  const data = JSON.parse(response.getContentText() || '{}');

  if (
    response.getResponseCode() !== 200 ||
    !data.users ||
    !data.users.length
  ) {
    throw new Error('Sessão Firebase inválida ou expirada. Entre novamente.');
  }

  return data.users[0];
}

function bookingContext_(bookingId, uid, idToken) {
  if (!bookingId) {
    throw new Error('ID do agendamento ausente.');
  }

  const booking = firestoreDocument_(
    'agendamentos',
    bookingId,
    idToken
  );

  if (booking.userId !== uid) {
    throw new Error('Agendamento não pertence à conta autenticada.');
  }

  const firebaseUser = lookupFirebaseUser_(idToken);
  // Alguns usuários antigos não têm documento usuarios/{uid}; nesse caso,
  // use o retrato de contato salvo na reserva e os dados do Firebase Auth.
  const profile = firestoreDocumentOptional_('usuarios', uid, idToken) || {};
  const pet = firestoreDocument_('pets', booking.dogId, idToken);

  if (pet.ownerId !== uid) {
    throw new Error('Pet não pertence à conta autenticada.');
  }

  return Object.assign({}, booking, {
    id: bookingId,
    userName: profile.name || booking.userName || firebaseUser.displayName || '',
    userEmail: profile.email || booking.userEmail || firebaseUser.email || '',
    userPhone: profile.phone || booking.userPhone || firebaseUser.phoneNumber || '',
    petSpecies: pet.species || '',
    petBreed: pet.breed || '',
    petSize: pet.size || '',
    petCoat: pet.coat || '',
    petSex: pet.sex || '',
    petAge: pet.age || '',
    petWeight: pet.weight || '',
    petNotes: pet.notes || '',
  });
}

function firestoreDocumentOptional_(collection, id, idToken) {
  if (!id) return null;
  const url = 'https://firestore.googleapis.com/v1/projects/' + FIREBASE_PROJECT_ID +
    '/databases/(default)/documents/' + collection + '/' + encodeURIComponent(id);
  const response = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + idToken },
    muteHttpExceptions: true,
  });
  if (response.getResponseCode() === 404) return null;
  const data = JSON.parse(response.getContentText() || '{}');
  if (response.getResponseCode() !== 200) {
    const message = data.error && data.error.message ? data.error.message : response.getResponseCode();
    throw new Error('Firestore não autorizou a leitura de ' + collection + ': ' + message);
  }
  return decodeFields_(data.fields || {});
}

function firestoreDocument_(collection, id, idToken) {
  const url =
    'https://firestore.googleapis.com/v1/projects/' +
    FIREBASE_PROJECT_ID +
    '/databases/(default)/documents/' +
    collection +
    '/' +
    encodeURIComponent(id);

  const response = UrlFetchApp.fetch(url, {
    headers: {
      Authorization: 'Bearer ' + idToken,
    },
    muteHttpExceptions: true,
  });

  const data = JSON.parse(response.getContentText() || '{}');

  if (response.getResponseCode() !== 200) {
    const message =
      data.error && data.error.message
        ? data.error.message
        : response.getResponseCode();

    throw new Error(
      'Firestore não autorizou a leitura de ' +
        collection +
        ': ' +
        message
    );
  }

  return decodeFields_(data.fields || {});
}

function decodeFields_(fields) {
  const result = {};

  Object.keys(fields).forEach(function (key) {
    result[key] = decodeValue_(fields[key]);
  });

  return result;
}

function decodeValue_(value) {
  if (Object.prototype.hasOwnProperty.call(value, 'stringValue')) {
    return value.stringValue;
  }

  if (Object.prototype.hasOwnProperty.call(value, 'integerValue')) {
    return Number(value.integerValue);
  }

  if (Object.prototype.hasOwnProperty.call(value, 'doubleValue')) {
    return Number(value.doubleValue);
  }

  if (Object.prototype.hasOwnProperty.call(value, 'booleanValue')) {
    return value.booleanValue;
  }

  if (Object.prototype.hasOwnProperty.call(value, 'timestampValue')) {
    return value.timestampValue;
  }

  if (Object.prototype.hasOwnProperty.call(value, 'nullValue')) {
    return null;
  }

  if (value.mapValue) {
    return decodeFields_(value.mapValue.fields || {});
  }

  if (value.arrayValue) {
    return (value.arrayValue.values || []).map(decodeValue_);
  }

  return null;
}

function createEvent_(booking) {
  if (!booking.date || !booking.time) {
    throw new Error('Data ou horário ausente no agendamento.');
  }

  const calendar = getCalendar_();
  const start = new Date(booking.date + 'T' + booking.time + ':00');
  const duration = Number(booking.duration) || 60;
  const end = new Date(start.getTime() + duration * 60000);

  if (calendar.getEvents(start, end).length) {
    return {
      ok: false,
      error: 'Esse horário está ocupado na agenda.',
    };
  }

  const service = booking.serviceName || 'Atendimento';
  const petName = booking.dogName || 'Pet';
  const ownerName = booking.userName || 'Tutor não informado';
  const phone = booking.userPhone || 'WhatsApp não informado';

  const description = [
    'Agendamento pelo site da ' + SHOP_NAME,
    '',
    'RESERVA',
    'Serviço: ' + service,
    'Data: ' + formatDate_(booking.date),
    'Horário: ' + booking.time,
    'Duração: ' + duration + ' minutos',
    'Valor: ' +
      (booking.price == null
        ? 'A combinar'
        : 'R$ ' + Number(booking.price).toFixed(2).replace('.', ',')),
    '',
    'TUTOR',
    'Nome: ' + ownerName,
    'WhatsApp: ' + phone,
    'E-mail: ' + (booking.userEmail || 'Não informado'),
    '',
    'PET',
    'Nome: ' + petName,
    'Espécie: ' + (booking.petSpecies || 'Não informado'),
    'Raça: ' + (booking.petBreed || 'Não informada'),
    'Porte: ' + (booking.petSize || 'Não informado'),
    'Pelagem: ' + (booking.petCoat || 'Não informada'),
    'Sexo: ' + (booking.petSex || 'Não informado'),
    'Idade: ' + (booking.petAge || 'Não informada'),
    'Peso: ' + (booking.petWeight || 'Não informado'),
    'Observações: ' + (booking.petNotes || 'Nenhuma'),
  ].join('\n');

  const event = calendar.createEvent(
    service + ' - ' + petName + ' | ' + ownerName,
    start,
    end,
    {
      description: description,
      location: SHOP_ADDRESS,
    }
  );

  // Uma falha no aviso não deve desfazer nem duplicar a reserva na agenda.
  let emailEnviado = false;
  try {
    const recipient = resolverEmailDono_();
    MailApp.sendEmail({
      to: recipient,
      subject: 'Novo agendamento - ' + petName + ' | ' + service,
      body: description,
      name: SHOP_NAME,
    });
    emailEnviado = true;
  } catch (error) {
    Logger.log('Evento criado, mas o aviso por e-mail falhou: ' + error.message);
  }

  return {
    ok: true,
    eventId: event.getId(),
    agendaEmUso: calendar.getName(),
    emailEnviado: emailEnviado,
  };
}

function cancelEvent_(booking) {
  if (!booking.eventId) {
    return {
      ok: true,
      eventoApagado: false,
    };
  }

  const event = getCalendar_().getEventById(booking.eventId);

  if (event) {
    event.deleteEvent();
  }

  return {
    ok: true,
    eventoApagado: !!event,
  };
}

function cancelForAccountDeletion_(booking, idToken) {
  if (booking.status !== 'confirmado') return { ok: true, ignorado: true };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(booking.date || '') || !/^\d{2}:\d{2}$/.test(booking.time || '')) {
    throw new Error('Data ou horário inválido no agendamento.');
  }
  const start = Utilities.parseDate(booking.date + ' ' + booking.time, TIMEZONE, 'yyyy-MM-dd HH:mm');
  if (start.getTime() <= Date.now()) return { ok: true, ignorado: true };

  booking.eventId = booking.gcalEventId || '';
  try {
    cancelEvent_(booking);
  } catch (error) {
    Logger.log('Falha ao remover evento na exclusão: ' + error.message);
    return { ok: false, stage: 'calendar' };
  }
  const properties = PropertiesService.getScriptProperties();
  const receiptKey = 'accountDeleteNotice:' + booking.id;
  if (booking.accountDeletionNotifiedAt || properties.getProperty(receiptKey)) return { ok: true, emailEnviado: true };

  try {
    const recipient = resolverEmailDono_();
    MailApp.sendEmail({
    to: recipient,
    subject: 'Agendamento cancelado após pedido de exclusão de conta - ' + (booking.dogName || 'Pet'),
    body: [
      'O cliente solicitou a exclusão da conta no site. O agendamento futuro foi cancelado.',
      '',
      'Tutor: ' + (booking.userName || 'Não informado'),
      'WhatsApp: ' + (booking.userPhone || 'Não informado'),
      'E-mail: ' + (booking.userEmail || 'Não informado'),
      'Pet: ' + (booking.dogName || 'Não informado'),
      'Serviço: ' + (booking.serviceName || 'Não informado'),
      'Data: ' + formatDate_(booking.date),
      'Horário: ' + booking.time,
    ].join('\n'),
    name: SHOP_NAME,
    });
  } catch (error) {
    Logger.log('Falha no aviso de exclusão: ' + error.message);
    return { ok: false, stage: 'email', reason: tipoFalhaEmail_(error) };
  }

  // Registra o envio enquanto a reserva ainda existe para evitar novo aviso em uma tentativa repetida.
  try {
    properties.setProperty(receiptKey, new Date().toISOString());
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const receipts = properties.getProperties();
    Object.keys(receipts).forEach(function (key) {
      if (key.indexOf('accountDeleteNotice:') === 0 && Date.parse(receipts[key]) < cutoff) properties.deleteProperty(key);
    });
  } catch (error) {
    Logger.log('Aviso enviado, mas não foi possível guardar o recibo local.');
  }
  const url = 'https://firestore.googleapis.com/v1/projects/' + FIREBASE_PROJECT_ID +
    '/databases/(default)/documents/agendamentos/' + encodeURIComponent(booking.id) +
    '?updateMask.fieldPaths=accountDeletionNotifiedAt';
  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'patch',
      headers: { Authorization: 'Bearer ' + idToken },
      contentType: 'application/json',
      payload: JSON.stringify({ fields: { accountDeletionNotifiedAt: { timestampValue: new Date().toISOString() } } }),
      muteHttpExceptions: true,
    });
    if (response.getResponseCode() !== 200) Logger.log('Aviso enviado, mas não foi possível registrar o envio.');
  } catch (error) {
    Logger.log('Aviso enviado, mas não foi possível registrar o envio.');
  }
  return { ok: true, emailEnviado: true };
}

function getBusy_(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Data inválida. Use AAAA-MM-DD.');
  }

  const calendar = getCalendar_();
  const start = new Date(date + 'T00:00:00');
  const end = new Date(date + 'T23:59:59');

  const busy = calendar.getEvents(start, end).map(function (event) {
    const allDay = event.isAllDayEvent();

    return {
      allDay: allDay,
      start: allDay
        ? '00:00'
        : Utilities.formatDate(event.getStartTime(), TIMEZONE, 'HH:mm'),
      end: allDay
        ? '23:59'
        : Utilities.formatDate(event.getEndTime(), TIMEZONE, 'HH:mm'),
    };
  });

  return {
    ok: true,
    date: date,
    busy: busy,
  };
}

function getCalendar_() {
  if (!CALENDAR_ID || CALENDAR_ID === 'primary') {
    return CalendarApp.getDefaultCalendar();
  }

  const calendar = CalendarApp.getCalendarById(CALENDAR_ID);

  if (!calendar) {
    throw new Error(
      'A conta que publicou o Apps Script não tem acesso ao ID de agenda configurado.'
    );
  }

  return calendar;
}

function formatDate_(date) {
  const parts = String(date).split('-');

  return parts.length === 3
    ? parts[2] + '/' + parts[1] + '/' + parts[0]
    : String(date);
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

