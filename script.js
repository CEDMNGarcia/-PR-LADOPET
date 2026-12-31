/* ============================================================
   Lá no Pet - Banheteria — script.js
   HTML + CSS + JavaScript puro. Sem frameworks, sem build.

   IMPORTANTE:
   Contas usam Firebase Authentication; dados de negócio usam Firestore.

   O código está organizado por responsabilidades:
     1. Configuração
     2. Camada de dados (Storage / "DB")
     3. Autenticação
     4. Pets
     5. Agendamentos
     6. Disponibilidade de horários
     7. Calendário (UI)
     8. Fluxo de agendamento (UI)
     9. Modais e conta (UI)
    10. Landing page (menu, animações, header)
    11. Inicialização
   ============================================================ */

'use strict';

/* ============================================================
   1. CONFIGURAÇÃO  — edite livremente
   ============================================================ */

// Serviços oferecidos. "price" em reais (a partir de), "duration" em minutos.
const SERVICES = [
  { id: 'banho',      nome: 'Banho',            desc: 'Banho completo com secagem, escovação e perfume.', price: null, duration: 60 },
  { id: 'banhotosa',  nome: 'Banho + Tosa',     desc: 'Banho e tosa na máquina ou na tesoura.', price: null, duration: 90 },
  { id: 'higienica',  nome: 'Tosa higiênica',   desc: 'Aparo nas patinhas, focinho e áreas íntimas.', price: null, duration: 30 },
  { id: 'spa',        nome: 'Hidratação & Spa', desc: 'Tratamento para deixar o pelo macio e brilhante.', price: null, duration: 75 },
];

// Horários base disponíveis todos os dias de atendimento (formato "HH:MM").
const BASE_TIMES = ['08:00', '09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00'];

// Dias da semana em que há atendimento (0 = domingo ... 6 = sábado).
const WORKING_WEEKDAYS = [1, 2, 3, 4, 5, 6]; // segunda a sábado

// Quantos dias à frente é possível agendar.
const BOOKING_WINDOW_DAYS = 60;

// Coleções do Firestore.
const DB_KEYS = {
  users: 'lanopet_users',
  dogs: 'lanopet_pets',
  bookings: 'lanopet_bookings',
};

const firebaseConfig = {
  apiKey: "AIzaSyANJZmf7wdhOUBeOHkv7jGJoOiX9ymyoEo",
  authDomain: "ladopet-ce76e.firebaseapp.com",
  projectId: "ladopet-ce76e",
  storageBucket: "ladopet-ce76e.firebasestorage.app",
  messagingSenderId: "1009579283893",
  appId: "1:1009579283893:web:91b07584066c9ee5b075fc",
  measurementId: "G-6MR3BR851Y",
};
firebase.initializeApp(firebaseConfig);
const firebaseAuth = firebase.auth();
const firestore = firebase.firestore();
let activeFirebaseUser = null;
let firestoreReady = false;

/* ------------------------------------------------------------
   INTEGRAÇÃO COM A AGENDA DO GOOGLE (opcional e gratuita)

   modo:
     'local'  -> tudo só no navegador (padrão). Não conversa com o Google.
     'google' -> usa um "app da web" do Google Apps Script (script.google.com),
                 que roda na SUA conta Google, sem servidor e sem chave secreta:
                   • agendamentos feitos no site viram eventos na sua Agenda
                   • compromissos na sua Agenda bloqueiam os horários no site
                     (ex.: "aniversário 12h–15h" some da lista de horários do site)

   Como ativar (passo a passo em GOOGLE-AGENDA-SETUP.md):
     1. Crie o Apps Script com o conteúdo de google-apps-script.gs
     2. Publique como "App da Web" (executar como: você / acesso: qualquer pessoa)
     3. Cole a URL publicada em appsScriptUrl abaixo e troque modo para 'google'
   ------------------------------------------------------------ */
const AGENDA = {
  modo: 'google',
  appsScriptUrl: 'https://script.google.com/macros/s/AKfycbydUkOQX9j5kqm2c7Gf00AQzSWiuSjXmsSROQA02UcsVCJIYGfXgvQ-joPkR3t_q02c/exec',
  timezone: 'America/Sao_Paulo',
  slotMinutos: 60,               // duração usada para detectar conflito de horário
  cacheSegundos: 60,             // por quanto tempo guardar a resposta do Google (sessão)
};

// Antecedência mínima para agendar: bloqueia horários que já passaram
// ou que estão a menos de X minutos de agora (ex.: 60 = 1 hora).
const MIN_ANTECEDENCIA_MIN = 60;

// O login Google usa o provedor já habilitado no Firebase Authentication.

/* ============================================================
   2. CAMADA DE DADOS (Firestore + cache em memória)
   ============================================================ */

const DB = {
  cache: { [DB_KEYS.users]: [], [DB_KEYS.dogs]: [], [DB_KEYS.bookings]: [] },
  busySlots: [],
  read(key) {
    return this.cache[key] || null;
  },
  async write(key, value) {
    if (!Array.isArray(value)) return false;
    if (!activeFirebaseUser || !firestoreReady) { this.cache[key] = value; return true; }
    const collection = firestore.collection(key === DB_KEYS.dogs ? 'pets' : key === DB_KEYS.bookings ? 'agendamentos' : 'usuarios');
    const ownId = activeFirebaseUser.uid;
    const previous = this.cache[key + '_persisted'] || [];
    const nextOwned = value.filter((x) => (key === DB_KEYS.users ? x.id === ownId : (x.ownerId || x.userId) === ownId));
    const previousOwned = previous.filter((x) => (key === DB_KEYS.users ? x.id === ownId : (x.ownerId || x.userId) === ownId));
    const batch = firestore.batch();
    nextOwned.forEach((item) => batch.set(collection.doc(item.id), item));
    previousOwned.filter((item) => !nextOwned.some((next) => next.id === item.id)).forEach((item) => batch.delete(collection.doc(item.id)));
    try {
      await batch.commit();
      this.cache[key] = value;
      this.cache[key + '_persisted'] = value.slice();
      return true;
    } catch (e) {
      console.error('Falha ao salvar no Firebase', e);
      showToast('Não foi possível salvar no Firebase. Confira sua conexão.');
      return false;
    }
  },
  list(key) {
    const value = this.read(key);
    return Array.isArray(value) ? value : [];
  },
  async load() {
    if (!activeFirebaseUser) { firestoreReady = false; return; }
    firestoreReady = false;
    const uid = activeFirebaseUser.uid;
    const [profile, pets, bookings] = await Promise.all([
      firestore.collection('usuarios').doc(uid).get(),
      firestore.collection('pets').where('ownerId', '==', uid).get(),
      firestore.collection('agendamentos').where('userId', '==', uid).get(),
    ]);
    this.cache[DB_KEYS.users] = profile.exists ? [{ id: uid, ...profile.data() }] : [];
    this.cache[DB_KEYS.dogs] = pets.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    this.cache[DB_KEYS.bookings] = bookings.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    Object.keys(this.cache).filter((key) => !key.endsWith('_persisted')).forEach((key) => { this.cache[key + '_persisted'] = this.cache[key].slice(); });
    firestoreReady = true;
  },
  async loadBusySlots() {
    const snapshot = await firestore.collection('horarios_reservados').get();
    this.busySlots = snapshot.docs.map((doc) => doc.data());
  },
};

// Gera um id simples e único o suficiente para uso local.
function uid(prefix) {
  return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/* ============================================================
   3. AUTENTICAÇÃO
   Senhas são gerenciadas pelo Firebase Authentication.
   ============================================================ */

async function registerUser({ name, email, phone, password }) {
  try {
    const credential = await firebaseAuth.createUserWithEmailAndPassword(String(email).trim().toLowerCase(), password);
    const user = { id: credential.user.uid, name: String(name).trim(), email: credential.user.email, phone: String(phone).trim(), createdAt: new Date().toISOString() };
    activeFirebaseUser = credential.user;
    await firestore.collection('usuarios').doc(user.id).set({ name: user.name, email: user.email, phone: user.phone, createdAt: user.createdAt });
    await DB.load();
    return { ok: true, user };
  } catch (e) { return { ok: false, error: firebaseAuthMessage(e) }; }
}

async function loginUser({ email, password }) {
  try {
    const credential = await firebaseAuth.signInWithEmailAndPassword(String(email).trim().toLowerCase(), password);
    activeFirebaseUser = credential.user;
    await DB.load();
    return { ok: true, user: getCurrentUser() };
  } catch (e) { return { ok: false, code: 'auth', error: firebaseAuthMessage(e) }; }
}

function firebaseAuthMessage(error) {
  const code = error && error.code;
  if (code === 'auth/email-already-in-use') return 'Já existe uma conta com este e-mail.';
  if (code === 'auth/invalid-email') return 'E-mail inválido.';
  if (code === 'auth/weak-password') return 'A senha deve ter pelo menos 6 caracteres.';
  if (code === 'auth/user-not-found' || code === 'auth/invalid-credential' || code === 'auth/wrong-password') return 'E-mail ou senha incorretos.';
  if (code === 'auth/network-request-failed') return 'Sem conexão com o Firebase. Tente novamente.';
  return error && error.message ? error.message : 'Não foi possível acessar sua conta.';
}

function logoutUser() { return firebaseAuth.signOut(); }

function getCurrentUser() {
  const authUser = activeFirebaseUser;
  if (!authUser) return null;
  return DB.list(DB_KEYS.users).find((u) => u.id === authUser.uid) || { id: authUser.uid, name: authUser.displayName || authUser.email.split('@')[0], email: authUser.email, phone: '' };
}

function isLoggedIn() {
  return !!getCurrentUser();
}

function normalizeBrazilPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) digits = digits.slice(2);
  return /^\d{10,11}$/.test(digits) ? '+55' + digits : '';
}

let phonePromptPromise = null;
function promptForPhone() {
  const user = getCurrentUser();
  if (!user) return Promise.resolve(false);
  if (normalizeBrazilPhone(user.phone)) return Promise.resolve(true);
  if (phonePromptPromise) return phonePromptPromise;
  phonePromptPromise = new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'reauth-dialog';
    dialog.innerHTML = '<form><h2>Seu WhatsApp</h2><p>Informe seu telefone com DDD para o contato sobre agendamentos.</p>' +
      '<label>Telefone / WhatsApp<input type="tel" autocomplete="tel" placeholder="(11) 90000-0000" required></label>' +
      '<p role="alert" hidden></p><div><button type="button">Agora não</button> <button type="submit">Salvar</button></div></form>';
    document.body.appendChild(dialog);
    const form = dialog.querySelector('form');
    const input = form.querySelector('input');
    const error = form.querySelector('[role="alert"]');
    const finish = (saved) => {
      dialog.close();
      dialog.remove();
      resolve(saved);
    };
    form.querySelector('[type="button"]').addEventListener('click', () => finish(false));
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(false); });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const phone = normalizeBrazilPhone(input.value);
      if (!phone) {
        error.textContent = 'Informe um telefone válido com DDD.';
        error.hidden = false;
        return;
      }
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        const result = await updateUser({ phone });
        if (!result.ok) throw new Error(result.error);
        finish(true);
        onAuthChanged();
        showToast('WhatsApp salvo.');
      } catch (failure) {
        error.textContent = 'Não foi possível salvar o telefone. Tente novamente.';
        error.hidden = false;
        submit.disabled = false;
      }
    });
    dialog.showModal();
    input.focus();
  }).finally(() => { phonePromptPromise = null; });
  return phonePromptPromise;
}

// Atualiza os dados do usuário logado (nome, e-mail, telefone).
async function updateUser(patch) {
  const user = getCurrentUser();
  if (!user) return { ok: false, error: 'Sessão expirada. Entre novamente.' };

  const next = { ...user, ...(patch.name != null ? { name: String(patch.name).trim() } : {}), ...(patch.phone != null ? { phone: String(patch.phone).trim() } : {}) };
  if (patch.email && String(patch.email).trim().toLowerCase() !== user.email) return { ok: false, error: 'Para alterar o e-mail, use a opção de gerenciamento da conta Firebase.' };
  await firestore.collection('usuarios').doc(user.id).set({ name: next.name, email: next.email, phone: next.phone, provider: next.provider || null, photo: next.photo || null }, { merge: true });
  DB.cache[DB_KEYS.users] = [next];
  return { ok: true, user: next };
}

function bookingIsFuture(booking) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(booking.date || '') || !/^\d{2}:\d{2}$/.test(booking.time || '')) {
    throw new Error('Data ou horário inválido em um agendamento.');
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: AGENDA.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((part) => [part.type, part.value]));
  const now = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  return `${booking.date}T${booking.time}:00` > now;
}

function reauthenticateForDeletion(authUser) {
  const providers = authUser.providerData.map((provider) => provider.providerId);
  if (providers.includes('google.com')) {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return authUser.reauthenticateWithPopup(provider);
  }
  if (!providers.includes('password') || !authUser.email) {
    return Promise.reject(new Error('Entre novamente para confirmar a exclusão.'));
  }
  return new Promise((resolve, reject) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'reauth-dialog';
    dialog.innerHTML = '<form><h2>Confirmar exclusão</h2><p>Digite sua senha para continuar.</p>' +
      '<input type="password" autocomplete="current-password" required aria-label="Senha">' +
      '<p role="alert" hidden></p><div><button type="button">Cancelar</button> ' +
      '<button type="submit">Confirmar</button></div></form>';
    document.body.appendChild(dialog);
    const form = dialog.querySelector('form');
    const password = form.querySelector('input');
    const errorText = form.querySelector('[role="alert"]');
    const finish = (error) => {
      password.value = '';
      dialog.close();
      dialog.remove();
      if (error) reject(error);
      else resolve();
    };
    form.querySelector('[type="button"]').addEventListener('click', () => finish(new Error('Confirmação cancelada.')));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(new Error('Confirmação cancelada.'));
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      submit.disabled = true;
      try {
        const credential = firebase.auth.EmailAuthProvider.credential(authUser.email, password.value);
        password.value = '';
        await authUser.reauthenticateWithCredential(credential);
        finish();
      } catch (error) {
        errorText.textContent = firebaseAuthMessage(error);
        errorText.hidden = false;
        submit.disabled = false;
        password.focus();
      }
    });
    dialog.showModal();
    password.focus();
  });
}

// Exclui a conta após cancelar as reservas futuras e avisar o proprietário.
async function deleteAccount() {
  const user = getCurrentUser();
  if (!user) return;
  const authUser = firebaseAuth.currentUser;
  if (!authUser) throw new Error('Entre novamente para confirmar a exclusão.');
  const tokenInfo = await authUser.getIdTokenResult();
  const signedInAt = Date.parse(tokenInfo.authTime);
  const sessionAge = Date.now() - signedInAt;
  // O Firebase exige login recente para excluir a conta.
  if (!Number.isFinite(sessionAge) || sessionAge < 0 || sessionAge > 2 * 60 * 1000) {
    await reauthenticateForDeletion(authUser);
  }

  const [ownedPets, ownedBookings, ownedSlots] = await Promise.all([
    firestore.collection('pets').where('ownerId', '==', user.id).get(),
    firestore.collection('agendamentos').where('userId', '==', user.id).get(),
    firestore.collection('horarios_reservados').where('ownerId', '==', user.id).get(),
  ]);
  const futureBookings = ownedBookings.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((booking) => booking.status === 'confirmado' && bookingIsFuture(booking));
  for (const booking of futureBookings) {
    try {
      const result = await GoogleAgenda.cancelarNaExclusao(booking);
      if (!result || !result.ok) {
        const emailMessages = {
          recipient: 'O evento foi removido. Configure um e-mail válido em OWNER_EMAIL nas propriedades do Apps Script e tente novamente.',
          quota: 'O evento foi removido. A cota de e-mails do Google acabou. Tente novamente após a renovação da cota.',
          authorization: 'O evento foi removido. Execute AUTORIZAR_INTEGRACOES no Apps Script e autorize o envio de e-mails.',
          other: 'O evento foi removido, mas o Google não conseguiu enviar o e-mail. Consulte a execução do Apps Script e tente novamente.',
        };
        const messages = {
          calendar: 'Não foi possível remover um evento da Agenda do Google. A conta foi mantida. Tente novamente.',
          email: emailMessages[result && result.reason] || emailMessages.other,
          busy: 'A agenda está processando outra solicitação. A conta foi mantida. Tente novamente.',
          booking: 'Não foi possível consultar a reserva no Apps Script. Entre novamente e tente excluir a conta.',
        };
        const failure = new Error(messages[result && result.stage] || 'O Apps Script não confirmou o cancelamento. A conta foi mantida. Tente novamente.');
        failure.code = 'booking-cancel-failed';
        throw failure;
      }
    } catch (error) {
      if (error.code === 'booking-cancel-failed') throw error;
      const failure = new Error('A conexão com o Apps Script falhou. A conta foi mantida. Verifique a conexão e tente novamente.');
      failure.code = 'booking-cancel-failed';
      throw failure;
    }
  }
  const refs = [firestore.collection('usuarios').doc(user.id), ...ownedPets.docs.map((d) => d.ref), ...ownedBookings.docs.map((d) => d.ref), ...ownedSlots.docs.map((d) => d.ref)];
  for (let i = 0; i < refs.length; i += 400) {
    const batch = firestore.batch();
    refs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
  await firebaseAuth.currentUser.delete();
}

/* ---------- Login com Google (Firebase Authentication) ---------- */
async function loginWithGoogle() {
  try {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const result = await firebaseAuth.signInWithPopup(provider);
    activeFirebaseUser = result.user;
    const profile = { id: result.user.uid, name: result.user.displayName || result.user.email.split('@')[0], email: result.user.email, phone: '', provider: 'google', photo: result.user.photoURL || '', createdAt: new Date().toISOString() };
    let firestoreWarning = false;
    try {
      const profileRef = firestore.collection('usuarios').doc(profile.id);
      const profileSnapshot = await profileRef.get();
      if (profileSnapshot.exists) Object.assign(profile, profileSnapshot.data());
      else await profileRef.set({ name: profile.name, email: profile.email, phone: '', provider: 'google', photo: profile.photo, createdAt: profile.createdAt });
      await DB.load();
    } catch (dbError) {
      console.error('Login Google concluído; falha ao carregar dados do Firestore.', dbError);
      firestoreWarning = true;
      DB.cache[DB_KEYS.users] = [profile];
      DB.cache[DB_KEYS.dogs] = [];
      DB.cache[DB_KEYS.bookings] = [];
      firestoreReady = false;
    }
    return { ok: true, user: getCurrentUser() || profile, firestoreWarning };
  } catch (e) { return { ok: false, error: firebaseAuthMessage(e) }; }
}

const GoogleLogin = {
  init() {
    [['googleBtnRegister', 'socialAuthRegister'], ['googleBtnLogin', 'socialAuthLogin']].forEach(([btnId, wrapId]) => {
      const slot = document.getElementById(btnId);
      const wrap = document.getElementById(wrapId);
      if (!slot || !wrap) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'google-login-button';
      button.innerHTML = '<span class="google-mark" aria-hidden="true">G</span><span>Continuar com Google</span>';
      button.addEventListener('click', () => this.signIn(button));
      slot.replaceChildren(button);
      wrap.hidden = false;
    });
  },

  async signIn(button) {
    button.disabled = true;
    try {
      const result = await loginWithGoogle();
      if (!result.ok) { showToast(result.error); return; }

      closeAllModals();
      showToast(`Bem-vindo(a), ${result.user.name.split(' ')[0]}! 🐾`);
      onAuthChanged();
      if (result.firestoreWarning) showToast('Login feito, mas os dados não carregaram. Confira se o Firestore e as regras foram publicados.');
      runPendingAfterAuth();
    } catch (e) {
      console.warn(e);
      showToast(firebaseAuthMessage(e));
    } finally {
      button.disabled = false;
    }
  },
};

/* ============================================================
   4. PETS
   ============================================================ */

async function saveDog(dog) {
  const user = getCurrentUser();
  if (!user) return { ok: false, error: 'Faça login para cadastrar um pet.' };

  const dogs = DB.list(DB_KEYS.dogs).slice();

  if (dog.id) {
    // edição
    const index = dogs.findIndex((d) => d.id === dog.id && d.ownerId === user.id);
    if (index === -1) return { ok: false, error: 'Pet não encontrado.' };
    dogs[index] = { ...dogs[index], ...dog };
  } else {
    // novo
    dog.id = uid('pet');
    dog.ownerId = user.id;
    dog.createdAt = new Date().toISOString();
    dogs.push(dog);
  }

  if (!await DB.write(DB_KEYS.dogs, dogs)) return { ok: false, error: 'Não foi possível salvar o pet no Firebase.' };
  return { ok: true, dog };
}

function loadDogs() {
  const user = getCurrentUser();
  if (!user) return [];
  return DB.list(DB_KEYS.dogs).filter((d) => d.ownerId === user.id);
}

function getDog(dogId) {
  return DB.list(DB_KEYS.dogs).find((d) => d.id === dogId) || null;
}

async function deleteDog(dogId) {
  const user = getCurrentUser();
  if (!user) return { ok: false };
  const dogs = DB.list(DB_KEYS.dogs).filter((d) => !(d.id === dogId && d.ownerId === user.id));
  const ok = await DB.write(DB_KEYS.dogs, dogs);
  return { ok };
}

/* ============================================================
   5. AGENDAMENTOS
   Estrutura de um agendamento:
   { id, userId, serviceId, serviceName, dogId, dogName,
     date: "YYYY-MM-DD", time: "HH:MM", duration, price, status }
   ============================================================ */

async function createBooking({ serviceId, dogId, date, time }) {
  const user = getCurrentUser();
  if (!user) return { ok: false, error: 'Faça login para agendar.' };
  if (!normalizeBrazilPhone(user.phone)) return { ok: false, error: 'Informe seu WhatsApp antes de agendar.' };

  const service = SERVICES.find((s) => s.id === serviceId);
  if (!service) return { ok: false, error: 'Serviço inválido.' };

  const dog = getDog(dogId);
  if (!dog || dog.ownerId !== user.id) return { ok: false, error: 'Selecione um pet válido.' };

  if (!isWorkingDay(date) || !BASE_TIMES.includes(time) || slotJaPassou(date, time)) return { ok: false, error: 'Este horário não está disponível.' };

  const booking = {
    id: uid('bk'),
    userId: user.id,
    userName: user.name || '',
    userEmail: user.email || '',
    userPhone: user.phone || '',
    serviceId: service.id,
    serviceName: service.nome,
    dogId: dog.id,
    dogName: dog.name,
    date,
    time,
    duration: service.duration,
    price: service.price,
    status: 'confirmado',
    createdAt: new Date().toISOString(),
  };

  try {
    const slotRef = firestore.collection('horarios_reservados').doc(`${date}_${time.replace(':', '-')}`);
    await firestore.runTransaction(async (transaction) => {
      const slot = await transaction.get(slotRef);
      if (slot.exists) throw new Error('SLOT_TAKEN');
      transaction.set(slotRef, { bookingId: booking.id, date, time, ownerId: user.id });
      transaction.set(firestore.collection('agendamentos').doc(booking.id), booking);
    });
    DB.cache[DB_KEYS.bookings].push(booking);
    DB.cache[DB_KEYS.bookings + '_persisted'] = DB.cache[DB_KEYS.bookings].slice();
    return { ok: true, booking };
  } catch (e) {
    console.error('Falha ao criar agendamento no Firestore:', e);
    if (e.message === 'SLOT_TAKEN') return { ok: false, error: 'Este horário acabou de ficar indisponível. Escolha outro.' };
    if (e.code === 'permission-denied') return { ok: false, error: 'O Firebase bloqueou a gravação (permission-denied). Publique as regras de firestore.rules no Console Firebase.' };
    if (e.code === 'failed-precondition') return { ok: false, error: 'O Firestore ainda não está pronto. Confira se o banco foi criado no Firebase Console.' };
    return { ok: false, error: `Falha ao salvar no Firebase${e.code ? ` (${e.code})` : ''}. ${e.message || 'Confira a conexão e as regras do Firestore.'}` };
  }
}

async function cancelBooking(bookingId, motivo) {
  const user = getCurrentUser();
  if (!user) return { ok: false };
  const bookings = DB.list(DB_KEYS.bookings).slice();
  const index = bookings.findIndex((b) => b.id === bookingId && b.userId === user.id);
  if (index === -1) return { ok: false };
  bookings[index].status = 'cancelado';
  bookings[index].cancelReason = String(motivo || '').trim();
  bookings[index].canceledAt = new Date().toISOString();
  if (!await DB.write(DB_KEYS.bookings, bookings)) return { ok: false };
  await firestore.collection('horarios_reservados').doc(`${bookings[index].date}_${bookings[index].time.replace(':', '-')}`).delete();
  return { ok: true, booking: bookings[index] };
}

// Aplica campos extras a um agendamento (ex.: id do evento do Google).
async function patchBooking(bookingId, patch) {
  const bookings = DB.list(DB_KEYS.bookings).slice();
  const i = bookings.findIndex((b) => b.id === bookingId);
  if (i === -1) return;
  bookings[i] = { ...bookings[i], ...patch };
  await DB.write(DB_KEYS.bookings, bookings);
}

// Remove de vez (usado quando o Google recusa o horário logo após criar local).
async function removeBooking(bookingId) {
  const booking = DB.list(DB_KEYS.bookings).find((b) => b.id === bookingId);
  await DB.write(DB_KEYS.bookings, DB.list(DB_KEYS.bookings).filter((b) => b.id !== bookingId));
  if (booking) await firestore.collection('horarios_reservados').doc(`${booking.date}_${booking.time.replace(':', '-')}`).delete();
}

// Cancela local + apaga o evento na Agenda do Google + dispara o e-mail
// de cancelamento (com a justificativa) para o proprietário.
async function cancelBookingSync(bookingId, motivo) {
  const user = getCurrentUser();
  const booking = DB.list(DB_KEYS.bookings).find((b) => b.id === bookingId);
  const result = await cancelBooking(bookingId, motivo);
  if (!result.ok) return result;

  try {
    await GoogleAgenda.cancelarEvento(booking, motivo, user);
  } catch (e) {
    console.warn('Não consegui avisar o Google/e-mail do cancelamento.', e);
  }
  return result;
}

function loadBookings() {
  const user = getCurrentUser();
  if (!user) return [];
  return DB.list(DB_KEYS.bookings)
    .filter((b) => b.userId === user.id)
    .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

/* ============================================================
   6. DISPONIBILIDADE DE HORÁRIOS
   A disponibilidade é sempre por DATA + HORÁRIO.
   Um agendamento em 15/09 15:00 não bloqueia 16/09 15:00.
   ============================================================ */

// Retorna os horários já ocupados (status confirmado) numa data.
function getTakenTimes(date) {
  const fromBookings = DB.list(DB_KEYS.bookings)
    .filter((b) => b.date === date && b.status === 'confirmado')
    .map((b) => b.time);
  const fromSlots = DB.busySlots.filter((slot) => slot.date === date).map((slot) => slot.time);
  return [...new Set([...fromBookings, ...fromSlots])];
}

// true se aquela data + horário está livre (checagem local + antecedência).
function checkAvailability(date, time) {
  if (!isWorkingDay(date)) return false;
  if (!BASE_TIMES.includes(time)) return false;
  if (slotJaPassou(date, time)) return false;
  return !getTakenTimes(date).includes(time);
}

// Lista de horários da data com marcação de ocupado (Firestore + Agenda Google).
function getAvailableTimes(date) {
  const taken = getTakenTimes(date);
  return BASE_TIMES.map((time) => ({ time, taken: taken.includes(time) }));
}

// "HH:MM" -> minutos desde 00:00
function hhmmToMin(s) {
  const [h, m] = String(s).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

// true se o horário (data + hora) já passou ou está perto demais de agora.
function slotJaPassou(dateKey, time) {
  const [h, m] = String(time).split(':').map(Number);
  const quando = fromKey(dateKey);
  quando.setHours(h || 0, m || 0, 0, 0);
  return quando.getTime() < Date.now() + MIN_ANTECEDENCIA_MIN * 60000;
}

/* ============================================================
   6b. AGENDA DO GOOGLE (opcional)
   Fala com o Web App do Apps Script. Se estiver em modo 'local'
   ou se a rede falhar, os agendamentos do Firestore continuam como fonte dos dados.
   ============================================================ */

const GoogleAgenda = {
  ativa() {
    return AGENDA.modo === 'google' && !!AGENDA.appsScriptUrl;
  },

  // fetch com tempo limite (não deixa a tela "travar" se o Google demorar).
  async _fetch(url, options, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 10000);
    try {
      const res = await fetch(url, { ...options, signal: ctrl.signal });
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  },

  async _get(params) {
    const url = new URL(AGENDA.appsScriptUrl);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    return this._fetch(url.toString(), { method: 'GET', redirect: 'follow' }, 9000);
  },

  async _post(body) {
    const currentUser = firebaseAuth.currentUser;
    if (!currentUser) throw new Error('Entre novamente para sincronizar o agendamento.');
    const firebaseIdToken = await currentUser.getIdToken();
    return this._fetch(AGENDA.appsScriptUrl, {
      method: 'POST',
      redirect: 'follow',
      // "text/plain" evita o preflight de CORS que o Apps Script não responde
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, firebaseIdToken }),
    }, body.action === 'cancel-account-deletion' ? 60000 : 15000);
  },

  // Retorna [{ title, allDay, start:'HH:MM', end:'HH:MM' }] para a data.
  async busy(dateKey) {
    if (!this.ativa()) return [];

    const cacheKey = 'lanopet_gbusy_' + dateKey;
    try {
      const cached = JSON.parse(sessionStorage.getItem(cacheKey) || 'null');
      if (cached && Date.now() - cached.t < AGENDA.cacheSegundos * 1000) return cached.v;
    } catch (e) { /* ignora cache inválido */ }

    try {
      const data = await this._get({ action: 'busy', date: dateKey });
      const busy = data && data.ok && Array.isArray(data.busy) ? data.busy : [];
      try { sessionStorage.setItem(cacheKey, JSON.stringify({ t: Date.now(), v: busy })); } catch (e) {}
      return busy;
    } catch (e) {
      console.warn('Agenda do Google indisponível — usando os horários do Firestore.', e);
      return [];
    }
  },

  async criarEvento(booking, user) {
    if (!this.ativa()) return { ok: false, skipped: true };
    return this._post({ action: 'create', bookingId: booking.id });
  },

  // Apaga o evento e manda o e-mail de cancelamento com a justificativa.
  async cancelarEvento(booking, motivo, user) {
    if (!this.ativa()) return { ok: false, skipped: true };
    if (!booking) return { ok: false, skipped: true };
    return this._post({ action: 'cancel', bookingId: booking.id, motivo: String(motivo || '').trim() });
  },

  async cancelarNaExclusao(booking) {
    if (!this.ativa()) return { ok: false, skipped: true };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await this._post({ action: 'cancel-account-deletion', bookingId: booking.id });
        if (result.stage !== 'busy' || attempt === 1) return result;
      } catch (error) {
        if (attempt === 1 || (error.code && error.code.startsWith('auth/'))) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  },

  // Só apaga o evento, sem e-mail (usado ao excluir a conta).
  async removerEvento(eventId) {
    return { ok: false, skipped: true };
  },
};

// Junta bloqueios locais + Agenda do Google -> Set de "HH:MM" indisponíveis.
async function getBlockedTimes(dateKey) {
  const blocked = new Set(getTakenTimes(dateKey)); // agendamentos locais

  // Antecedência mínima (não deixa marcar hoje para daqui a pouco / no passado).
  BASE_TIMES.forEach((t) => { if (slotJaPassou(dateKey, t)) blocked.add(t); });

  const busy = await GoogleAgenda.busy(dateKey);
  busy.forEach((b) => {
    const bs = hhmmToMin(b.start || '00:00');
    const be = hhmmToMin(b.end || '23:59');
    BASE_TIMES.forEach((t) => {
      const ss = hhmmToMin(t);
      const se = ss + AGENDA.slotMinutos;
      if (ss < be && se > bs) blocked.add(t); // há sobreposição -> bloqueia
    });
  });

  return blocked;
}

// Link "Adicionar ao Google Agenda" (funciona sem login e sem API).
function googleCalLink(booking) {
  const d = booking.date.replace(/-/g, '');
  const startHM = booking.time.replace(':', '') + '00';
  const endMin = hhmmToMin(booking.time) + (booking.duration || AGENDA.slotMinutos);
  const endHM = String(Math.floor(endMin / 60)).padStart(2, '0') + String(endMin % 60).padStart(2, '0') + '00';
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${booking.serviceName} - ${booking.dogName}`,
    dates: `${d}T${startHM}/${d}T${endHM}`,
    details: 'Agendamento feito pelo site da Lá no Pet.',
    location: 'Avenida dos Ingás, 298 - Polvilho, Portal Ipês III, Cajamar - SP',
    ctz: AGENDA.timezone,
  });
  return 'https://calendar.google.com/calendar/render?' + params.toString();
}

/* ============================================================
   7. CALENDÁRIO (UI)
   ============================================================ */

const MONTH_LABELS = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

// Helpers de data em fuso local (evita problemas de UTC com toISOString).
function toKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
function formatDateBR(key) {
  const d = fromKey(key);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

function isWorkingDay(key) {
  const d = fromKey(key);
  const today = startOfToday();
  const maxDate = new Date(today);
  maxDate.setDate(maxDate.getDate() + BOOKING_WINDOW_DAYS);

  if (d < today) return false;
  if (d > maxDate) return false;
  if (!WORKING_WEEKDAYS.includes(d.getDay())) return false;

  // Dia disponível apenas se tiver ao menos um horário livre e ainda no prazo.
  const taken = getTakenTimes(key);
  return BASE_TIMES.some((t) => !taken.includes(t) && !slotJaPassou(key, t));
}

const Calendar = {
  viewYear: 0,
  viewMonth: 0,
  onSelect: null,

  init(onSelect) {
    this.onSelect = onSelect;
    const today = startOfToday();
    this.viewYear = today.getFullYear();
    this.viewMonth = today.getMonth();

    document.getElementById('calPrev').addEventListener('click', () => this.move(-1));
    document.getElementById('calNext').addEventListener('click', () => this.move(1));
    this.render();
  },

  move(delta) {
    this.viewMonth += delta;
    if (this.viewMonth < 0) { this.viewMonth = 11; this.viewYear--; }
    if (this.viewMonth > 11) { this.viewMonth = 0; this.viewYear++; }
    this.render();
  },

  render() {
    const label = document.getElementById('calLabel');
    const grid = document.getElementById('calGrid');
    label.textContent = `${MONTH_LABELS[this.viewMonth]} ${this.viewYear}`;
    grid.innerHTML = '';

    const today = startOfToday();
    const firstDay = new Date(this.viewYear, this.viewMonth, 1);
    const daysInMonth = new Date(this.viewYear, this.viewMonth + 1, 0).getDate();

    // Segunda = 0 ... Domingo = 6
    let startOffset = firstDay.getDay() - 1;
    if (startOffset < 0) startOffset = 6;

    // Limita navegação para trás.
    const prevBtn = document.getElementById('calPrev');
    prevBtn.disabled = this.viewYear === today.getFullYear() && this.viewMonth <= today.getMonth();

    for (let i = 0; i < startOffset; i++) {
      const empty = document.createElement('div');
      empty.className = 'cal-day empty';
      grid.appendChild(empty);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dateObj = new Date(this.viewYear, this.viewMonth, day);
      const key = toKey(dateObj);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cal-day';
      cell.textContent = String(day);
      cell.setAttribute('role', 'gridcell');

      if (key === toKey(today)) cell.classList.add('today');

      if (isWorkingDay(key)) {
        cell.classList.add('available');
        cell.setAttribute('aria-label', `${day} de ${MONTH_LABELS[this.viewMonth]}, disponível`);
        cell.addEventListener('click', () => {
          grid.querySelectorAll('.cal-day.selected').forEach((el) => el.classList.remove('selected'));
          cell.classList.add('selected');
          if (this.onSelect) this.onSelect(key);
        });
      } else {
        cell.classList.add('unavailable');
        cell.disabled = true;
        cell.setAttribute('aria-label', `${day} de ${MONTH_LABELS[this.viewMonth]}, indisponível`);
      }

      grid.appendChild(cell);
    }
  },

  refresh() {
    this.render();
  },
};

/* ============================================================
   8. FLUXO DE AGENDAMENTO (UI)
   Máquina de estados simples: passos 1 a 4.
   ============================================================ */

const Booking = {
  step: 1,
  serviceId: null,
  date: null,
  time: null,
  dogId: null,

  init() {
    this.renderServiceOptions();

    document.getElementById('toStep2').addEventListener('click', () => this.goTo(2));
    document.getElementById('toStep3').addEventListener('click', () => this.goTo(3));
    document.getElementById('toStep4').addEventListener('click', () => this.goTo(4));

    document.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => this.goTo(Number(btn.dataset.goto)));
    });

    Calendar.init((dateKey) => {
      this.date = dateKey;
      this.time = null;
      document.getElementById('toStep3').disabled = false;
      this.renderTimes();
    });

    document.getElementById('confirmBooking').addEventListener('click', () => this.confirm());
    document.getElementById('addDogFromBooking').addEventListener('click', () => openDogModal());
    document.getElementById('dogSelect').addEventListener('change', (e) => {
      this.dogId = e.target.value || null;
      this.updateSummary();
    });

    // Botões "Agendar" espalhados pela landing page.
    document.querySelectorAll('.js-agendar').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nome = btn.dataset.servico;
        const service = SERVICES.find((s) => s.nome === nome);
        if (service) this.selectService(service.id, { scroll: true });
      });
    });
  },

  renderServiceOptions() {
    const wrap = document.getElementById('serviceOptions');
    wrap.innerHTML = '';
    SERVICES.forEach((s) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'service-option';
      btn.dataset.id = s.id;
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', 'false');
      btn.innerHTML = `
        <strong>${s.nome}</strong>
        <span>${s.desc}</span>
        <span class="so-price">Valor sob consulta · ${s.duration} min</span>`;
      btn.addEventListener('click', () => this.selectService(s.id));
      wrap.appendChild(btn);
    });
  },

  selectService(serviceId, opts = {}) {
    this.serviceId = serviceId;
    document.querySelectorAll('.service-option').forEach((el) => {
      const active = el.dataset.id === serviceId;
      el.classList.toggle('selected', active);
      el.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    document.getElementById('toStep2').disabled = false;

    if (opts.scroll) {
      document.getElementById('agendamento').scrollIntoView({ behavior: 'smooth' });
      this.goTo(2);
    }
  },

  async renderTimes() {
    const wrap = document.getElementById('timeSlots');
    const title = document.getElementById('timesTitle');

    if (!this.date) return;
    const reqDate = this.date;
    title.textContent = `3. Horários disponíveis para ${formatDateBR(this.date)}`;
    wrap.innerHTML = '<p class="time-slots-empty">Carregando horários…</p>';

    // Combina agendamentos locais + compromissos da Agenda do Google.
    const blocked = await getBlockedTimes(reqDate);
    if (this.date !== reqDate) return; // o usuário trocou de data enquanto carregava

    wrap.innerHTML = '';
    const slots = BASE_TIMES.map((time) => ({ time, taken: blocked.has(time) }));
    const freeCount = slots.filter((s) => !s.taken).length;

    if (freeCount === 0) {
      wrap.innerHTML = '<p class="time-slots-empty">Nenhum horário disponível nesta data. Escolha outro dia.</p>';
      return;
    }

    slots.forEach(({ time, taken }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'time-slot' + (taken ? ' taken' : '');
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', 'false');
      btn.innerHTML = taken ? `${time}<small>Ocupado</small>` : time;

      if (taken) {
        btn.disabled = true;
      } else {
        btn.addEventListener('click', () => {
          wrap.querySelectorAll('.time-slot').forEach((el) => {
            el.classList.remove('selected');
            el.setAttribute('aria-checked', 'false');
          });
          btn.classList.add('selected');
          btn.setAttribute('aria-checked', 'true');
          this.time = time;
          document.getElementById('toStep4').disabled = false;
        });
      }
      wrap.appendChild(btn);
    });
  },

  goTo(step) {
    // Validações de avanço.
    if (step >= 2 && !this.serviceId) return;
    if (step >= 3 && !this.date) return;
    if (step >= 4 && !this.time) return;

    this.step = step;

    document.querySelectorAll('.booking-step').forEach((el) => {
      el.hidden = Number(el.dataset.step) !== step;
    });

    document.querySelectorAll('#bookingProgress li').forEach((li) => {
      const n = Number(li.dataset.step);
      li.classList.toggle('is-active', n === step);
      li.classList.toggle('is-done', n < step);
    });

    if (step === 3) this.renderTimes();
    if (step === 4) this.prepareSummary();

    document.getElementById('agendamento').scrollIntoView({ behavior: 'smooth', block: 'start' });
  },

  prepareSummary() {
    const picker = document.getElementById('dogPicker');
    const select = document.getElementById('dogSelect');
    const loginNote = document.getElementById('loginNote');

    if (isLoggedIn()) {
      const dogs = loadDogs();
      picker.hidden = false;
      loginNote.hidden = true;

      select.innerHTML = '';
      if (dogs.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Você ainda não cadastrou um pet';
        select.appendChild(opt);
        this.dogId = null;
      } else {
        dogs.forEach((d) => {
          const opt = document.createElement('option');
          opt.value = d.id;
          opt.textContent = `${d.name}${d.breed ? ' · ' + d.breed : ''}`;
          select.appendChild(opt);
        });
        this.dogId = this.dogId && dogs.some((d) => d.id === this.dogId) ? this.dogId : dogs[0].id;
        select.value = this.dogId;
      }
    } else {
      picker.hidden = true;
      loginNote.hidden = false;
      this.dogId = null;
    }

    this.updateSummary();
  },

  updateSummary() {
    const service = SERVICES.find((s) => s.id === this.serviceId);
    const dog = this.dogId ? getDog(this.dogId) : null;

    document.getElementById('sumService').textContent = service ? service.nome : '—';
    document.getElementById('sumDog').textContent = dog ? dog.name : (isLoggedIn() ? 'Selecione um pet' : 'Após o login');
    document.getElementById('sumDate').textContent = this.date ? formatDateBR(this.date) : '—';
    document.getElementById('sumTime').textContent = this.time || '—';
    document.getElementById('sumDuration').textContent = service ? `${service.duration} minutos` : '—';
    document.getElementById('sumPrice').textContent = service ? 'Sob consulta' : '—';
  },

  async confirm() {
    // 1. Precisa estar logado.
    if (!isLoggedIn()) {
      pendingAfterAuth = () => this.goTo(4);
      openAuthModal('register');
      showToast('Crie sua conta para finalizar o agendamento.');
      return;
    }
    if (!await promptForPhone()) return;

    // 2. Precisa ter um pet selecionado.
    const dogs = loadDogs();
    if (dogs.length === 0) {
      showToast('Cadastre seu pet para concluir. 🐾');
      openDogModal();
      return;
    }
    if (!this.dogId) {
      showToast('Selecione o pet do atendimento.');
      return;
    }

    const confirmBtn = document.getElementById('confirmBooking');
    confirmBtn.disabled = true;

    // 3. Reserva o horário e grava o agendamento no Firestore.
    const result = await createBooking({
      serviceId: this.serviceId,
      dogId: this.dogId,
      date: this.date,
      time: this.time,
    });

    if (!result.ok) {
      confirmBtn.disabled = false;
      showToast(result.error);
      if (String(result.error).includes('indisponível')) this.goTo(3);
      return;
    }

    // 4. Sincroniza com a Agenda do Google (se estiver ativa).
    if (GoogleAgenda.ativa()) {
      confirmBtn.textContent = 'Sincronizando com a Agenda…';
      try {
        const g = await GoogleAgenda.criarEvento(result.booking, getCurrentUser());
        if (g && g.ok && g.eventId) {
          await patchBooking(result.booking.id, { gcalEventId: g.eventId });
          result.booking.gcalEventId = g.eventId;
        } else if (g && /ocupad/i.test(g.error || '')) {
          await removeBooking(result.booking.id); // desfaz: o Google recusou o horário
          this.setBusyCacheDirty();
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Confirmar agendamento';
          showToast('Esse horário acabou de ser ocupado na agenda. Escolha outro.');
          this.goTo(3);
          return;
        } else {
          showToast(`Agendamento salvo no site, mas não entrou no Google Calendar: ${g && g.error ? g.error : 'tente novamente mais tarde.'}`);
        }
      } catch (e) {
        showToast('Agendamento salvo no site, mas não consegui conectar ao Google Calendar. Confira a implantação do Apps Script.');
      }
    }

    confirmBtn.disabled = false;
    confirmBtn.textContent = 'Confirmar agendamento';
    showSuccess(result.booking);
    if (!GoogleAgenda.ativa()) showToast('Salvo no site. A Agenda do Google ainda não está configurada.');
    Calendar.refresh();
    this.reset();
  },

  // Força a próxima leitura de horários a buscar de novo no Google.
  setBusyCacheDirty() {
    Object.keys(sessionStorage)
      .filter((k) => k.startsWith('lanopet_gbusy_'))
      .forEach((k) => sessionStorage.removeItem(k));
  },

  reset() {
    this.step = 1;
    this.serviceId = null;
    this.date = null;
    this.time = null;
    this.dogId = null;
    document.getElementById('toStep2').disabled = true;
    document.getElementById('toStep3').disabled = true;
    document.getElementById('toStep4').disabled = true;
    document.querySelectorAll('.service-option').forEach((el) => el.classList.remove('selected'));
    document.querySelectorAll('.cal-day.selected').forEach((el) => el.classList.remove('selected'));
    this.goTo(1);
  },
};

/* ============================================================
   9. MODAIS E CONTA (UI)
   ============================================================ */

let pendingAfterAuth = null; // callback a executar após login/cadastro

// Empilhamento de modais: o último aberto fica SEMPRE por cima.
// (Sem isso, o formulário do pet abria ATRÁS do modal "Minha conta".)
const MODAL_Z_BASE = 200;
let modalZ = MODAL_Z_BASE;

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = false;
  modalZ += 1;
  modal.style.zIndex = String(modalZ);
  document.body.style.overflow = 'hidden';
  // O modal de cima começa do topo, não herda o scroll do que está atrás.
  const card = modal.querySelector('.modal-card');
  if (card) card.scrollTop = 0;
  const focusable = modal.querySelector('input, select, textarea, button');
  if (focusable) setTimeout(() => focusable.focus(), 50);
}

function closeModal(modal) {
  if (!modal) return;
  modal.hidden = true;
  modal.style.zIndex = '';
  if (document.querySelectorAll('.modal:not([hidden])').length === 0) {
    document.body.style.overflow = '';
    modalZ = MODAL_Z_BASE;
  }
}

function closeAllModals() {
  document.querySelectorAll('.modal:not([hidden])').forEach((m) => {
    m.hidden = true;
    m.style.zIndex = '';
  });
  document.body.style.overflow = '';
  modalZ = MODAL_Z_BASE;
}

// Devolve o modal que está visualmente por cima (para o ESC fechar só ele).
function topModal() {
  const abertos = [...document.querySelectorAll('.modal:not([hidden])')];
  if (!abertos.length) return null;
  return abertos.reduce((maior, m) =>
    Number(m.style.zIndex || 0) >= Number(maior.style.zIndex || 0) ? m : maior);
}

/* ---------- Autenticação (UI) ---------- */

function openAuthModal(panel = 'register') {
  switchAuthPanel(panel);
  openModal('authModal');
}

function switchAuthPanel(panel) {
  document.getElementById('registerPanel').hidden = panel !== 'register';
  document.getElementById('loginPanel').hidden = panel !== 'login';
}

async function handleRegister(e) {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('registerError');
  errorEl.hidden = true;

  const name = form.name.value.trim();
  const email = form.email.value.trim();
  const phone = normalizeBrazilPhone(form.phone.value);
  const password = form.password.value;
  const password2 = form.password2.value;

  if (!name || !email || !phone || !password) {
    return showFormError(errorEl, 'Preencha os campos e informe um telefone válido com DDD.');
  }
  if (password.length < 6) {
    return showFormError(errorEl, 'A senha deve ter pelo menos 6 caracteres.');
  }
  if (password !== password2) {
    return showFormError(errorEl, 'As senhas não conferem.');
  }

  const result = await registerUser({ name, email, phone, password });
  if (!result.ok) return showFormError(errorEl, result.error);

  form.reset();
  closeAllModals();
  showToast(`Bem-vindo(a), ${result.user.name.split(' ')[0]}! 🐾`);
  onAuthChanged();
  runPendingAfterAuth();
}

async function handleLogin(e) {
  e.preventDefault();
  const form = e.target;
  const errorEl = document.getElementById('loginError');
  errorEl.hidden = true;

  const email = form.email.value.trim();
  const result = await loginUser({ email, password: form.password.value });

  if (!result.ok) {
    // Conta inexistente (ex.: foi excluída, ou é outro navegador):
    // oferece criar a conta já com o e-mail digitado.
    if (result.code === 'sem-conta') {
      errorEl.innerHTML =
        escapeHtml(result.error) +
        ' <button type="button" class="link-btn" id="goRegisterFromLogin">Criar uma conta com este e-mail</button>';
      errorEl.hidden = false;
      const go = document.getElementById('goRegisterFromLogin');
      if (go) go.addEventListener('click', () => {
        switchAuthPanel('register');
        document.getElementById('regEmail').value = email;
        document.getElementById('registerError').hidden = true;
        document.getElementById('regName').focus();
      });
      return;
    }
    return showFormError(errorEl, result.error);
  }

  form.reset();
  closeAllModals();
  showToast(`Que bom te ver de novo, ${result.user.name.split(' ')[0]}!`);
  onAuthChanged();
  runPendingAfterAuth();
}

async function runPendingAfterAuth() {
  if (firestoreReady) await promptForPhone();
  if (typeof pendingAfterAuth === 'function') {
    const fn = pendingAfterAuth;
    pendingAfterAuth = null;
    setTimeout(fn, 250);
  }
}

function showFormError(el, msg) {
  el.textContent = msg;
  el.hidden = false;
}

/* ---------- Pet (UI) ---------- */

function openDogModal(dogId) {
  if (!isLoggedIn()) {
    pendingAfterAuth = () => openDogModal(dogId);
    openAuthModal('register');
    return;
  }

  const form = document.getElementById('dogForm');
  form.reset();
  document.getElementById('dogError').hidden = true;
  const preview = document.getElementById('dogPhotoPreview');
  preview.style.backgroundImage = '';
  preview.textContent = '🐾';
  dogPhotoData = '';

  const title = document.getElementById('dogModalTitle');

  if (dogId) {
    const dog = getDog(dogId);
    if (dog) {
      title.textContent = 'Editar pet';
      document.getElementById('dogId').value = dog.id;
      document.getElementById('dogName').value = dog.name || '';
      document.getElementById('dogSpecies').value = dog.species || 'Cachorro';
      document.getElementById('dogBreed').value = dog.breed || '';
      document.getElementById('dogAge').value = dog.age || '';
      document.getElementById('dogWeight').value = dog.weight || '';
      document.getElementById('dogSize').value = dog.size || 'Pequeno';
      document.getElementById('dogCoat').value = dog.coat || 'Curta';
      document.getElementById('dogSex').value = dog.sex || 'Macho';
      document.getElementById('dogNotes').value = dog.notes || '';
      if (dog.photo) {
        dogPhotoData = dog.photo;
        preview.style.backgroundImage = `url(${dog.photo})`;
        preview.textContent = '';
      }
    }
  } else {
    title.textContent = 'Cadastre seu pet';
    document.getElementById('dogId').value = '';
  }

  openModal('dogModal');
}

let dogPhotoData = '';

function handleDogPhoto(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;

  if (file.size > 3 * 1024 * 1024) {
    showToast('Escolha uma imagem de até 3 MB.');
    e.target.value = '';
    return;
  }

  // Redimensiona a foto para manter o documento do pet abaixo do limite do Firestore.
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const max = 320;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      dogPhotoData = canvas.toDataURL('image/jpeg', 0.62);

      const preview = document.getElementById('dogPhotoPreview');
      preview.style.backgroundImage = `url(${dogPhotoData})`;
      preview.textContent = '';
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

async function handleDogSubmit(e) {
  e.preventDefault();
  const errorEl = document.getElementById('dogError');
  errorEl.hidden = true;

  const name = document.getElementById('dogName').value.trim();
  if (!name) return showFormError(errorEl, 'Informe o nome do pet.');

  const dog = {
    id: document.getElementById('dogId').value || undefined,
    name,
    species: document.getElementById('dogSpecies').value,
    breed: document.getElementById('dogBreed').value.trim(),
    age: document.getElementById('dogAge').value,
    weight: document.getElementById('dogWeight').value,
    size: document.getElementById('dogSize').value,
    coat: document.getElementById('dogCoat').value,
    sex: document.getElementById('dogSex').value,
    notes: document.getElementById('dogNotes').value.trim(),
    photo: dogPhotoData || '',
  };

  const result = await saveDog(dog);
  if (!result.ok) return showFormError(errorEl, result.error);

  closeModal(document.getElementById('dogModal'));
  showToast('Pet salvo com sucesso! 🐾');
  renderAccount();

  // Se veio do fluxo de agendamento, atualiza o seletor.
  if (Booking.step === 4) Booking.prepareSummary();
}

/* ---------- Minha conta (UI) ---------- */

function openAccountModal() {
  if (!isLoggedIn()) {
    openAuthModal('login');
    return;
  }
  toggleProfileEdit(false); // sempre abre no modo visualização
  renderAccount();
  openModal('accountModal');
}

// Alterna entre "ver dados" e "editar dados".
function toggleProfileEdit(on) {
  const user = getCurrentUser();
  const form = document.getElementById('profileForm');
  const view = document.getElementById('profileView');
  const editBtn = document.getElementById('btnEditProfile');
  if (!form || !view) return;

  if (on && user) {
    document.getElementById('pfName').value = user.name || '';
    document.getElementById('pfEmail').value = user.email || '';
    document.getElementById('pfPhone').value = user.phone || '';
    document.getElementById('profileError').hidden = true;
  }
  view.hidden = on;
  form.hidden = !on;
  if (editBtn) editBtn.hidden = on;
}

async function handleProfileSubmit(e) {
  e.preventDefault();
  const err = document.getElementById('profileError');
  err.hidden = true;

  const name = document.getElementById('pfName').value.trim();
  const email = document.getElementById('pfEmail').value.trim();
  const phone = document.getElementById('pfPhone').value.trim();

  if (!name) return showFormError(err, 'Informe o seu nome.');
  if (!email || !/.+@.+\..+/.test(email)) return showFormError(err, 'Informe um e-mail válido.');

  const result = await updateUser({ name, email, phone });
  if (!result.ok) return showFormError(err, result.error);

  toggleProfileEdit(false);
  onAuthChanged();
  renderAccount();
  showToast('Dados atualizados! ✅');
}

async function handleDeleteAccount() {
  if (!confirm('Excluir sua conta? Isso remove seu perfil, pets e agendamentos do Firebase.\n\nNão dá para desfazer.')) return;
  const button = document.getElementById('btnDeleteAccount');
  button.disabled = true;
  try {
    await deleteAccount();
    closeAllModals();
    Booking.setBusyCacheDirty();
    onAuthChanged();
    showToast('Conta excluída. Para agendar de novo, crie uma conta nova.');
  } catch (error) {
    console.error('Falha ao excluir conta', error);
    const canceled = error.message === 'Confirmação cancelada.' || error.code === 'auth/popup-closed-by-user' || error.code === 'auth/cancelled-popup-request';
    showToast(canceled ? 'Exclusão cancelada. Seus dados foram mantidos.' :
      error.code === 'auth/user-mismatch' ? 'Confirme com a mesma conta usada no site.' :
      error.code === 'auth/requires-recent-login' ? 'Entre novamente antes de excluir a conta.' :
      error.code === 'booking-cancel-failed' ? error.message : 'Não foi possível concluir a exclusão. Tente novamente.');
  } finally {
    button.disabled = false;
  }
}

function renderAccount() {
  const user = getCurrentUser();
  if (!user) return;

  // Meus dados (visualização)
  document.getElementById('profileView').innerHTML = `
    <div><span>Nome</span><strong>${escapeHtml(user.name)}</strong></div>
    <div><span>E-mail</span><strong>${escapeHtml(user.email)}</strong></div>
    <div><span>WhatsApp</span><strong>${user.phone ? escapeHtml(user.phone) : '<em>não informado</em>'}</strong></div>
    ${user.provider === 'google' ? '<div><span>Acesso</span><strong>Conta Google</strong></div>' : ''}`;

  // Pets
  const dogs = loadDogs();
  const dogWrap = document.getElementById('dogCards');
  if (dogs.length === 0) {
    dogWrap.innerHTML = '<p class="empty-state">Você ainda não cadastrou nenhum pet.</p>';
  } else {
    dogWrap.innerHTML = dogs.map((d) => `
      <div class="dog-card">
        <div class="dog-thumb" ${d.photo ? `style="background-image:url(${d.photo})"` : ''}>${d.photo ? '' : (d.species === 'Gato' ? '🐱' : '🐶')}</div>
        <div class="dog-card-info">
          <strong>${escapeHtml(d.name)}</strong>
          <span>${escapeHtml(d.species || 'Cachorro')}${d.breed ? ' · ' + escapeHtml(d.breed) : ''}</span>
          <span>${d.age ? escapeHtml(d.age) + ' ano(s)' : ''} ${d.size ? '· ' + escapeHtml(d.size) : ''} ${d.coat ? '· pelo ' + escapeHtml(d.coat).toLowerCase() : ''}</span>
          <div class="dog-card-actions">
            <button type="button" data-edit-dog="${d.id}">Editar</button>
            <button type="button" class="danger" data-delete-dog="${d.id}">Excluir</button>
          </div>
        </div>
      </div>`).join('');
  }

  // Agendamentos
  const bookings = loadBookings();
  const bWrap = document.getElementById('bookingCards');
  if (bookings.length === 0) {
    bWrap.innerHTML = '<p class="empty-state">Nenhum agendamento por aqui ainda.</p>';
  } else {
    bWrap.innerHTML = bookings.map((b) => `
      <div class="b-card">
        <div class="b-card-top">
          <strong>🐾 ${escapeHtml(b.dogName)}</strong>
          <span class="b-status ${b.status}">${b.status === 'confirmado' ? 'Agendado' : 'Cancelado'}</span>
        </div>
        <p class="b-card-meta">${escapeHtml(b.serviceName)} · ${formatDateBR(b.date)} às ${b.time} · ${b.duration} min · valor sob consulta</p>
        ${b.status === 'confirmado' ? `
          <div class="b-card-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-cancel-booking="${b.id}">Cancelar</button>
            ${b.gcalEventId ? '<span class="gcal-ok">✓ na Agenda do Google</span>' : `<a class="gcal-link" href="${googleCalLink(b)}" target="_blank" rel="noopener">📅 Agenda do Google</a>`}
          </div>` : ''}
        ${b.status === 'cancelado' && b.cancelReason ? `
          <div class="b-card-reason"><span>Motivo informado</span>${escapeHtml(b.cancelReason)}</div>` : ''}
      </div>`).join('');
  }
}

/* ---------- Cancelamento com justificativa (UI) ---------- */

function openCancelModal(bookingId) {
  const b = DB.list(DB_KEYS.bookings).find((x) => x.id === bookingId);
  if (!b) return;

  document.getElementById('cancelBookingId').value = bookingId;
  document.getElementById('cancelReason').value = '';
  document.getElementById('cancelError').hidden = true;
  document.getElementById('cancelSummary').innerHTML = `
    <div>🐾 ${escapeHtml(b.dogName)}</div>
    <div>🛁 ${escapeHtml(b.serviceName)}</div>
    <div>📅 ${formatDateBR(b.date)} às ${b.time}</div>`;

  openModal('cancelModal');
}

async function handleCancelSubmit(e) {
  e.preventDefault();
  const errorEl = document.getElementById('cancelError');
  errorEl.hidden = true;

  const bookingId = document.getElementById('cancelBookingId').value;
  const motivo = document.getElementById('cancelReason').value.trim();

  if (motivo.length < 5) {
    return showFormError(errorEl, 'Escreva o motivo do cancelamento (pelo menos 5 caracteres).');
  }

  const btn = document.getElementById('cancelSubmitBtn');
  btn.disabled = true;
  btn.textContent = 'Cancelando…';

  const result = await cancelBookingSync(bookingId, motivo);

  btn.disabled = false;
  btn.textContent = 'Confirmar cancelamento';

  if (!result.ok) {
    return showFormError(errorEl, 'Não consegui cancelar agora. Tente novamente.');
  }

  closeModal(document.getElementById('cancelModal'));
  Booking.setBusyCacheDirty();
  renderAccount();
  Calendar.refresh();
  showToast('Agendamento cancelado. A Lá no Pet foi avisada. 🐾');
}

/* ---------- Confirmação (UI) ---------- */

function showSuccess(booking) {
  let extra = '';
  if (GoogleAgenda.ativa() && booking.gcalEventId) {
    extra = '<p class="gcal-ok">✓ Adicionado à Agenda do Google</p>';
  } else {
    extra = `<a class="gcal-link" href="${googleCalLink(booking)}" target="_blank" rel="noopener">📅 Adicionar à minha Agenda do Google</a>`;
  }
  document.getElementById('successDetails').innerHTML = `
    <div>🐾 ${escapeHtml(booking.dogName)}</div>
    <div>📅 ${formatDateBR(booking.date)}</div>
    <div>⏰ ${booking.time}</div>
    <div>🛁 ${escapeHtml(booking.serviceName)}</div>
    ${extra}`;
  closeAllModals();
  openModal('successModal');
}

/* ---------- Header: estado logado / deslogado ---------- */

function onAuthChanged() {
  const user = getCurrentUser();
  const footerBtn = document.getElementById('btnAccount');
  if (footerBtn) footerBtn.textContent = user ? `Minha conta (${user.name.split(' ')[0]})` : 'Minha conta';
  const navBtn = document.getElementById('btnAccountNav');
  if (navBtn) navBtn.textContent = user ? `Minha conta (${user.name.split(' ')[0]})` : 'Minha conta';

  const iconBtn = document.getElementById('btnAccountIcon');
  if (iconBtn) {
    const rotulo = user ? `Minha conta (${user.name.split(' ')[0]})` : 'Entrar / Minha conta';
    iconBtn.classList.toggle('is-logged', !!user);
    iconBtn.setAttribute('aria-label', rotulo);
    iconBtn.setAttribute('title', rotulo);
  }
  renderAccount();
}

/* ============================================================
   10. LANDING PAGE (menu, animações, header)
   ============================================================ */

function initHeader() {
  const header = document.querySelector('.site-header');
  const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 20);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });
}

function initMobileMenu() {
  const hamburger = document.getElementById('hamburger');
  const nav = document.getElementById('mainNav');

  const toggle = (open) => {
    const willOpen = open ?? !nav.classList.contains('open');
    nav.classList.toggle('open', willOpen);
    hamburger.classList.toggle('open', willOpen);
    hamburger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    hamburger.setAttribute('aria-label', willOpen ? 'Fechar menu' : 'Abrir menu');
  };

  hamburger.addEventListener('click', () => toggle());
  nav.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => toggle(false)));
}

function initReveal() {
  const items = Array.from(document.querySelectorAll('.reveal'));

  // Revela tudo que já está (ou quase) visível na tela.
  const revealVisible = () => {
    const limit = window.innerHeight + 80;
    items.forEach((el) => {
      if (el.classList.contains('visible')) return;
      if (el.getBoundingClientRect().top < limit) el.classList.add('visible');
    });
  };

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0, rootMargin: '0px 0px -8% 0px' });
    items.forEach((el) => observer.observe(el));
  }

  // Fallback robusto: também revela via scroll (cobre navegadores/abas
  // em que o IntersectionObserver não dispara de imediato).
  revealVisible();
  window.addEventListener('scroll', revealVisible, { passive: true });
  window.addEventListener('resize', revealVisible, { passive: true });
  // Rede de segurança: nada fica invisível para sempre.
  setTimeout(() => items.forEach((el) => el.classList.add('visible')), 2500);
}

/* ============================================================
   UTILITÁRIOS
   ============================================================ */

let toastTimer = null;
function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3600);
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/* ============================================================
   11. INICIALIZAÇÃO
   ============================================================ */

document.addEventListener('DOMContentLoaded', () => {
  // Landing page
  initHeader();
  initMobileMenu();
  initReveal();

  // Fluxo de agendamento + calendário
  Booking.init();

  // Autenticação
  document.getElementById('registerForm').addEventListener('submit', handleRegister);
  document.getElementById('loginForm').addEventListener('submit', handleLogin);
  document.querySelectorAll('[data-auth-switch]').forEach((btn) => {
    btn.addEventListener('click', () => switchAuthPanel(btn.dataset.authSwitch));
  });
  GoogleLogin.init();

  // Pet
  document.getElementById('dogForm').addEventListener('submit', handleDogSubmit);
  document.getElementById('dogPhoto').addEventListener('change', handleDogPhoto);

  // Conta (ícone no header, link no rodapé, link no menu do celular)
  ['btnAccountIcon', 'btnAccount', 'btnAccountNav'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', (e) => { e.preventDefault(); openAccountModal(); });
  });
  document.getElementById('btnAddDog').addEventListener('click', () => openDogModal());
  document.getElementById('btnLogout').addEventListener('click', () => {
    logoutUser();
    closeAllModals();
    onAuthChanged();
    showToast('Você saiu da sua conta. Entre novamente quando quiser.');
    openAuthModal('login');
  });

  // Perfil: editar / cancelar / excluir conta
  document.getElementById('btnEditProfile').addEventListener('click', () => toggleProfileEdit(true));
  document.getElementById('btnCancelProfile').addEventListener('click', () => toggleProfileEdit(false));
  document.getElementById('profileForm').addEventListener('submit', handleProfileSubmit);
  document.getElementById('btnDeleteAccount').addEventListener('click', handleDeleteAccount);

  // Delegação de eventos dentro do modal "Minha conta"
  document.getElementById('accountModal').addEventListener('click', async (e) => {
    const editId = e.target.getAttribute('data-edit-dog');
    const delId = e.target.getAttribute('data-delete-dog');
    const cancelId = e.target.getAttribute('data-cancel-booking');

    if (editId) openDogModal(editId);
    if (delId) {
      if (confirm('Tem certeza que deseja excluir este pet?')) {
        const result = await deleteDog(delId);
        if (!result.ok) return showToast('Não foi possível remover o pet no Firebase.');
        renderAccount();
        showToast('Pet removido.');
      }
    }
    // Abre o modal que pede a justificativa (não cancela direto).
    if (cancelId) openCancelModal(cancelId);
  });

  // Cancelamento com justificativa
  document.getElementById('cancelForm').addEventListener('submit', handleCancelSubmit);

  // Sucesso -> ver agendamentos
  document.getElementById('successViewBookings').addEventListener('click', () => {
    closeAllModals();
    openAccountModal();
  });

  // Fechamento genérico de modais (X, overlay, ESC)
  document.querySelectorAll('[data-close]').forEach((el) => {
    el.addEventListener('click', () => closeModal(el.closest('.modal')));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal(topModal()); // fecha só o modal de cima
  });

  firebaseAuth.onAuthStateChanged(async (user) => {
    activeFirebaseUser = user;
    firestoreReady = false;
    if (!user) {
      DB.cache[DB_KEYS.users] = [];
      DB.cache[DB_KEYS.dogs] = [];
      DB.cache[DB_KEYS.bookings] = [];
      onAuthChanged();
      Calendar.refresh();
      return;
    }
    try {
      await DB.load();
      onAuthChanged();
      Calendar.refresh();
      if (window._bookingUnsubscribe) window._bookingUnsubscribe();
      window._bookingUnsubscribe = firestore.collection('agendamentos').where('userId', '==', user.uid).onSnapshot((snapshot) => {
        DB.cache[DB_KEYS.bookings] = snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
        DB.cache[DB_KEYS.bookings + '_persisted'] = DB.cache[DB_KEYS.bookings].slice();
        Calendar.refresh();
        if (!document.getElementById('accountModal').hidden) renderAccount();
      }, (error) => console.error('Falha ao acompanhar agendamentos', error));
    } catch (error) {
      console.error('Falha ao carregar dados do Firebase', error);
      showToast('Não consegui carregar seus dados do Firebase. Tente atualizar a página.');
    }
  });
  DB.loadBusySlots().then(() => Calendar.refresh()).catch((error) => console.error('Falha ao carregar horários reservados', error));
  window._slotsUnsubscribe = firestore.collection('horarios_reservados').onSnapshot((snapshot) => {
    DB.busySlots = snapshot.docs.map((doc) => doc.data());
    Calendar.refresh();
  }, (error) => console.error('Falha ao acompanhar horários reservados', error));
});
