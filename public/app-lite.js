// TALE client (REST + SSE, без socket.io)
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

function getServerUrl() {
  const saved = localStorage.getItem('tale_server_url');
  if (saved) return saved.replace(/\/$/, '');
  if (location.protocol.startsWith('http')) return location.origin;
  return 'http://localhost:3000';
}

let SERVER = getServerUrl();
let token = localStorage.getItem('tale_token') || '';
let currentUser = null;
let currentAvatarColor = '#c1121f';
let currentProfile = null;
let activeChatId = null;
let chats = {};
let heartbeatTimer = null;
let evtSource = null;

const authScreen = $('#auth-screen');
const appScreen = $('#app-screen');
const loginForm = $('#login-form');
const registerForm = $('#register-form');
const phoneForm = $('#phone-form');
const loginError = $('#login-error');
const registerError = $('#register-error');
const phoneError = $('#phone-error');
const serverStatus = $('#server-status');
const chatsList = $('#chats-list');
const messagesEl = $('#messages');
const messageForm = $('#message-form');
const messageInput = $('#message-input');

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(SERVER + path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Ошибка'), { data, status: res.status });
  return data;
}

function getAvatarLetter(name) {
  return (name || '?').charAt(0).toUpperCase();
}

function isValidUsername(name) {
  const n = String(name || '').trim();
  return /^[a-zA-Z0-9_]{4,20}$/.test(n) && /[a-zA-Z]/.test(n);
}

// --- sounds (minimal) ---
const Sounds = {
  enabled: true,
  volume: 0.7,
  ctx: null,
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx?.state === 'suspended') this.ctx.resume();
  },
  tone(freq, dur, type = 'sine', gain = 1) {
    if (!this.enabled) return;
    this.ensure();
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(this.volume * gain * 0.2, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(this.ctx.destination);
    o.start(t0); o.stop(t0 + dur + 0.02);
  },
  send() { this.tone(660, 0.08); setTimeout(() => this.tone(880, 0.1), 70); },
  receive() { this.tone(520, 0.12, 'triangle'); },
  click() { this.tone(800, 0.04, 'square', 0.3); },
  accept() { this.tone(523, 0.1); setTimeout(() => this.tone(659, 0.12), 100); }
};

function applyAvatarFrame(el, frameId) {
  if (!el) return;
  el.className = el.className.split(/\s+/).filter(c => c && !c.startsWith('frame-')).join(' ');
  el.classList.add('avatar');
  if (el.id === 'profile-avatar') el.classList.add('large');
  el.classList.add('frame-' + (frameId || 'none'));
}

function formatMinutes(m) {
  m = Math.floor(m || 0);
  if (m < 60) return m + ' мин';
  const h = Math.floor(m / 60);
  return h + ' ч ' + (m % 60) + ' мин';
}

function setProfile(p) {
  if (!p) return;
  currentProfile = p;
  currentUser = p.username;
  currentAvatarColor = p.avatarColor;
  const av = $('#current-avatar');
  if (av) {
    av.textContent = getAvatarLetter(p.username);
    av.style.background = p.avatarColor;
    applyAvatarFrame(av, p.frame);
  }
  const un = $('#current-username');
  if (un) un.textContent = p.username;
}

function showAuth() {
  stopRealtime();
  stopHeartbeat();
  appScreen.classList.add('hidden');
  authScreen.classList.remove('hidden');
  currentUser = null;
  token = '';
  localStorage.removeItem('tale_token');
}

function showApp() {
  authScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');
  if (currentProfile) setProfile(currentProfile);
  renderChatsList();
  clearChat();
  startHeartbeat();
  startRealtime();
}

function renderChatsList(filter = '') {
  const entries = Object.entries(chats)
    .filter(([, c]) => !filter || c.name.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => (b[1].lastTime || 0) - (a[1].lastTime || 0));
  if (!entries.length) {
    chatsList.innerHTML = `<div style="padding:40px 20px;text-align:center;color:var(--text-secondary);font-size:14px;">Пока нет чатов.<br>Создайте первый!</div>`;
    return;
  }
  chatsList.innerHTML = entries.map(([id, c]) => `
    <div class="chat-item ${id === activeChatId ? 'active' : ''}" data-id="${id}">
      <div class="avatar" style="background:${c.avatarColor || '#c1121f'}">${c.type === 'group' ? '#' : getAvatarLetter(c.name)}</div>
      <div class="info">
        <div class="name">${escapeHtml(c.name)}</div>
        <div class="last-msg">${escapeHtml(c.lastMsg || '')}</div>
      </div>
      <div class="time">${c.lastTime ? new Date(c.lastTime).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' }) : ''}</div>
    </div>
  `).join('');
  chatsList.querySelectorAll('.chat-item').forEach(el => {
    el.onclick = () => openChat(el.dataset.id);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function clearChat() {
  activeChatId = null;
  messagesEl.innerHTML = `<div style="padding:40px;text-align:center;color:var(--text-secondary);">Выберите чат</div>`;
  $('#chat-name').textContent = 'Чат';
}

async function openChat(chatId) {
  activeChatId = chatId;
  const chat = chats[chatId];
  if (!chat) return;
  $('#chat-name').textContent = chat.name;
  const av = $('#chat-avatar');
  av.textContent = chat.type === 'group' ? '#' : getAvatarLetter(chat.name);
  av.style.background = chat.avatarColor || '#c1121f';
  renderChatsList($('#search-chats')?.value || '');
  appScreen.classList.add('chat-open');
  try {
    const res = await api('/api/messages?chatId=' + encodeURIComponent(chatId));
    messagesEl.innerHTML = '';
    (res.messages || []).forEach(appendMessage);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  } catch (e) {
    messagesEl.innerHTML = `<div style="padding:20px;color:var(--danger);">${escapeHtml(e.message)}</div>`;
  }
}

function appendMessage(msg) {
  const mine = msg.from === currentUser;
  const div = document.createElement('div');
  div.className = 'message ' + (mine ? 'out' : 'in');
  div.dataset.id = msg.id;
  let body = '';
  if (msg.sticker) body = `<div class="sticker">${msg.sticker}</div>`;
  else body = `<div class="text">${escapeHtml(msg.text || '')}</div>`;
  div.innerHTML = `
    ${!mine ? `<div class="msg-from">${escapeHtml(msg.from)}</div>` : ''}
    ${body}
    <div class="msg-meta">
      <span class="msg-time">${new Date(msg.time).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}</span>
      ${mine ? '<button type="button" class="delete-btn" title="Удалить">✕</button>' : ''}
    </div>
  `;
  const del = div.querySelector('.delete-btn');
  if (del) del.onclick = async () => {
    try {
      await api('/api/messages/delete', { method: 'POST', body: JSON.stringify({ chatId: activeChatId, messageId: msg.id }) });
      div.remove();
    } catch (e) { alert(e.message); }
  };
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(async () => {
    try {
      const res = await api('/api/heartbeat', { method: 'POST', body: '{}' });
      if (res.profile) setProfile(res.profile);
    } catch (_) {}
  }, 60000);
}
function stopHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

function startRealtime() {
  stopRealtime();
  if (!token) return;
  try {
    evtSource = new EventSource(SERVER + '/api/events', /* no headers in browser EventSource */);
  } catch (_) {}
  // EventSource can't send Authorization header in most browsers — use polling fallback
  stopRealtime();
  evtSource = setInterval(async () => {
    if (!activeChatId) return;
    try {
      const res = await api('/api/messages?chatId=' + encodeURIComponent(activeChatId));
      const list = res.messages || [];
      const existing = new Set([...messagesEl.querySelectorAll('.message')].map(el => el.dataset.id));
      list.forEach(m => {
        if (!existing.has(m.id)) {
          appendMessage(m);
          if (m.from !== currentUser) Sounds.receive();
        }
      });
      // remove deleted
      const ids = new Set(list.map(m => m.id));
      messagesEl.querySelectorAll('.message').forEach(el => {
        if (el.dataset.id && !ids.has(el.dataset.id)) el.remove();
      });
    } catch (_) {}
  }, 2500);
}
function stopRealtime() {
  if (evtSource && evtSource.close) evtSource.close();
  if (typeof evtSource === 'number') clearInterval(evtSource);
  evtSource = null;
}

// --- auth tabs ---
$$('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    $$('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    const which = tab.dataset.tab;
    loginForm.classList.toggle('hidden', which !== 'login');
    registerForm.classList.toggle('hidden', which !== 'register');
    phoneForm?.classList.toggle('hidden', which !== 'phone');
  });
});

loginForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.textContent = '';
  try {
    const res = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('#login-username').value,
        password: $('#login-password').value
      })
    });
    token = res.token;
    localStorage.setItem('tale_token', token);
    chats = res.chats || {};
    setProfile(res.user);
    showApp();
  } catch (err) {
    loginError.textContent = err.message;
  }
});

registerForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  registerError.textContent = '';
  const username = $('#reg-username').value.trim();
  const password = $('#reg-password').value;
  if (!isValidUsername(username)) {
    registerError.textContent = 'Username: латиница, цифры и _, от 4 до 20';
    return;
  }
  if (password !== $('#reg-password2').value) {
    registerError.textContent = 'Пароли не совпадают';
    return;
  }
  try {
    await api('/api/register', { method: 'POST', body: JSON.stringify({ username, password }) });
    const res = await api('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    token = res.token;
    localStorage.setItem('tale_token', token);
    chats = res.chats || {};
    setProfile(res.user);
    showApp();
  } catch (err) {
    registerError.textContent = err.message;
  }
});

$('#phone-send-code')?.addEventListener('click', async () => {
  phoneError.textContent = '';
  try {
    const res = await api('/api/phone/code', {
      method: 'POST',
      body: JSON.stringify({ phone: $('#phone-number').value })
    });
    $('#code-group')?.classList.remove('hidden');
    $('#phone-username-group')?.classList.remove('hidden');
    $('#phone-username-hint')?.classList.remove('hidden');
    $('#phone-verify-btn')?.classList.remove('hidden');
    $('#phone-send-code')?.classList.add('hidden');
    $('#phone-hint').textContent = res.message || 'Код: 1234';
  } catch (err) {
    phoneError.textContent = err.message;
  }
});

phoneForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  phoneError.textContent = '';
  const username = ($('#phone-username')?.value || '').trim();
  if (username && !isValidUsername(username)) {
    phoneError.textContent = 'Username: латиница, цифры и _, от 4 символов';
    return;
  }
  try {
    const res = await api('/api/phone/verify', {
      method: 'POST',
      body: JSON.stringify({
        phone: $('#phone-number').value,
        code: $('#phone-code').value,
        username
      })
    });
    token = res.token;
    localStorage.setItem('tale_token', token);
    chats = res.chats || {};
    setProfile(res.user);
    showApp();
  } catch (err) {
    phoneError.textContent = err.message;
    if (err.data?.needUsername) {
      $('#phone-username-group')?.classList.remove('hidden');
    }
  }
});

messageForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeChatId) return;
  const text = messageInput.value.trim();
  if (!text) return;
  messageInput.value = '';
  try {
    const res = await api('/api/messages', {
      method: 'POST',
      body: JSON.stringify({ chatId: activeChatId, text })
    });
    appendMessage(res.message);
    if (chats[activeChatId]) {
      chats[activeChatId].lastMsg = text;
      chats[activeChatId].lastTime = res.message.time;
      renderChatsList($('#search-chats')?.value || '');
    }
    Sounds.send();
  } catch (err) {
    alert(err.message);
  }
});

$('#new-chat-btn')?.addEventListener('click', () => {
  $('#new-chat-modal')?.classList.remove('hidden');
});
$('#cancel-new-chat')?.addEventListener('click', () => {
  $('#new-chat-modal')?.classList.add('hidden');
});
$('#create-chat')?.addEventListener('click', async () => {
  const otherUsername = $('#new-chat-username')?.value.trim();
  const err = $('#new-chat-error');
  if (err) err.textContent = '';
  try {
    const res = await api('/api/chats/create', {
      method: 'POST',
      body: JSON.stringify({ otherUsername })
    });
    chats[res.chatId] = res.chat;
    $('#new-chat-modal')?.classList.add('hidden');
    renderChatsList();
    openChat(res.chatId);
  } catch (e) {
    if (err) err.textContent = e.message;
  }
});

$('#logout-btn')?.addEventListener('click', () => showAuth());
$('#back-btn')?.addEventListener('click', () => {
  appScreen.classList.remove('chat-open');
  clearChat();
  renderChatsList();
});
$('#search-chats')?.addEventListener('input', (e) => renderChatsList(e.target.value));

// profile
function renderProfileModal() {
  if (!currentProfile) return;
  const p = currentProfile;
  $('#profile-banner').className = 'profile-banner banner-' + (p.banner || 'default');
  const av = $('#profile-avatar');
  av.textContent = getAvatarLetter(p.username);
  av.style.background = p.avatarColor;
  applyAvatarFrame(av, p.frame);
  $('#profile-name').textContent = p.username;
  $('#profile-time').textContent = 'Время в TALE: ' + formatMinutes(p.totalMinutes);

  const framesEl = $('#profile-frames');
  framesEl.innerHTML = (p.frames || []).map(f => {
    const unlocked = (p.unlockedFrames || []).includes(f.id);
    const active = p.frame === f.id;
    return `<div class="cosmetic-cell"><button type="button" class="cosmetic-item ${active ? 'active' : ''} ${unlocked ? '' : 'locked'}" data-type="frame" data-id="${f.id}" ${unlocked ? '' : 'disabled'}>
      <div class="mini-avatar" style="background:${p.avatarColor}">${getAvatarLetter(p.username)}</div>
      ${unlocked ? '' : '<div class="lock">🔒</div>'}
    </button><div class="cosmetic-label">${f.name}</div></div>`;
  }).join('');
  const bansEl = $('#profile-banners');
  bansEl.innerHTML = (p.banners || []).map(b => {
    const unlocked = (p.unlockedBanners || []).includes(b.id);
    const active = p.banner === b.id;
    return `<div class="cosmetic-cell"><button type="button" class="cosmetic-item ${active ? 'active' : ''} ${unlocked ? '' : 'locked'}" data-type="banner" data-id="${b.id}" ${unlocked ? '' : 'disabled'}>
      <div class="mini-banner banner-${b.id}"></div>
      ${unlocked ? '' : '<div class="lock">🔒</div>'}
    </button><div class="cosmetic-label">${b.name}</div></div>`;
  }).join('');
  [...framesEl.querySelectorAll('.cosmetic-item:not(.locked)'), ...bansEl.querySelectorAll('.cosmetic-item:not(.locked)')].forEach(btn => {
    btn.onclick = async () => {
      try {
        const res = await api('/api/equip', { method: 'POST', body: JSON.stringify({ type: btn.dataset.type, id: btn.dataset.id }) });
        setProfile(res.profile);
        renderProfileModal();
        Sounds.click();
      } catch (e) { alert(e.message); }
    };
  });
}

$('#open-profile')?.addEventListener('click', () => {
  renderProfileModal();
  $('#profile-modal')?.classList.remove('hidden');
});
$('#close-profile')?.addEventListener('click', () => $('#profile-modal')?.classList.add('hidden'));

// settings (basic)
$('#settings-btn')?.addEventListener('click', () => $('#settings-modal')?.classList.remove('hidden'));
$('#close-settings')?.addEventListener('click', () => $('#settings-modal')?.classList.add('hidden'));
$$('#theme-options .theme-swatch').forEach(btn => {
  btn.addEventListener('click', () => {
    const theme = btn.dataset.theme;
    if (theme === 'crimson') document.body.removeAttribute('data-theme');
    else document.body.setAttribute('data-theme', theme);
    localStorage.setItem('tale_settings', JSON.stringify({ ...(JSON.parse(localStorage.getItem('tale_settings') || '{}')), theme }));
    $$('#theme-options .theme-swatch').forEach(b => b.classList.toggle('active', b === btn));
  });
});

// server config
$('#toggle-server-cfg')?.addEventListener('click', () => $('#server-cfg-panel')?.classList.toggle('hidden'));
if ($('#server-url-input')) $('#server-url-input').value = SERVER;
$('#save-server-url')?.addEventListener('click', () => {
  let url = ($('#server-url-input')?.value || '').trim().replace(/\/$/, '');
  if (!url) return;
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
  localStorage.setItem('tale_server_url', url);
  location.reload();
});

// stickers quick
const stickers = ['🔥', '❤️', '😂', '👍', '🎉', '😎', '💀', '✨', '👻', '🌶️'];
$('#sticker-btn')?.addEventListener('click', async () => {
  if (!activeChatId) return;
  const sticker = stickers[Math.floor(Math.random() * stickers.length)];
  try {
    const res = await api('/api/messages', {
      method: 'POST',
      body: JSON.stringify({ chatId: activeChatId, sticker })
    });
    appendMessage(res.message);
    Sounds.send();
  } catch (e) { alert(e.message); }
});

// boot
(async () => {
  serverStatus.textContent = 'Подключение к ' + SERVER + '...';
  try {
    await api('/api/health');
    serverStatus.textContent = '● Сервер TALE онлайн';
    serverStatus.className = 'server-status connected';
  } catch {
    serverStatus.textContent = '● Нет связи с сервером. Запусти: node server-lite.js';
    serverStatus.className = 'server-status error';
  }
  if (token) {
    try {
      const res = await api('/api/me');
      chats = res.chats || {};
      setProfile(res.user);
      showApp();
    } catch {
      showAuth();
    }
  }
})();
