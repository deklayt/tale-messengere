// ========== SOCKET ==========
function getServerUrl() {
  // Для APK / другого устройства сохраняем адрес сервера
  const saved = localStorage.getItem('tale_server_url');
  if (saved) return saved.replace(/\/$/, '');
  // В браузере на том же хосте — текущий origin
  if (location.protocol.startsWith('http')) return location.origin;
  return 'http://localhost:3000';
}

let SERVER_URL = getServerUrl();
let socket = io(SERVER_URL, { autoConnect: false });

// ========== STATE ==========
let currentUser = null;
let currentAvatarColor = '#00a884';
let currentProfile = null;
let heartbeatTimer = null;
let activeChatId = null;
let activeChatName = null;
let activeChatType = null;
let chats = {};
let onlineUsers = [];
let peerConnection = null;
let localStream = null;
let isVideoCall = false;
let callTarget = null;
let isMuted = false;
let isCameraOff = false;
let pendingFile = null;

// Voice recording
let mediaRecorder = null;
let recordedChunks = [];
let recordingTimer = null;
let recordingSeconds = 0;
let recordingStream = null;

// ========== DOM ==========
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

const authScreen = $('#auth-screen');
const appScreen = $('#app-screen');
const loginForm = $('#login-form');
const registerForm = $('#register-form');
const loginError = $('#login-error');
const registerError = $('#register-error');
const serverStatus = $('#server-status');
const chatsList = $('#chats-list');
const messagesEl = $('#messages');
const inputArea = $('#input-area');
const messageForm = $('#message-form');
const messageInput = $('#message-input');
const newChatModal = $('#new-chat-modal');
const newGroupModal = $('#new-group-modal');
const callScreen = $('#call-screen');
const incomingCall = $('#incoming-call');
const emojiPicker = $('#emoji-picker');
const stickerPicker = $('#sticker-picker');
const filePreview = $('#file-preview');
const recordingBar = $('#recording-bar');

// ========== UTILS ==========
function getAvatarLetter(name) {
  return (name || '?')[0].toUpperCase();
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function formatDate(ts) {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return formatTime(ts);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / (1024 * 1024)).toFixed(1) + ' МБ';
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function formatRecTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m + ':' + String(s).padStart(2, '0');
}

// ========== EMOJI & STICKERS ==========
const EMOJIS = [
  '😀','😂','😍','🥰','😎','🤩','😊','😉','🤗','🤔',
  '😢','😭','😡','🤯','🥳','😴','🤮','🤢','👻','💀',
  '👍','👎','👏','🙌','🤝','✌️','🤞','🤘','💪','❤️',
  '🔥','⭐','🎉','💯','✅','❌','⚡','💬','📞','📹',
  '🍕','🍔','🍟','🍩','☕','🍺','🎵','🎮','⚽','🏀'
];

const STICKERS = [
  '😀','😂','🤣','😍','🥰','😎','🤩','🥳','🤯','😱',
  '😢','😭','😡','🤬','🤢','🤮','😴','🤤','🥶','🥵',
  '👻','💀','👽','🤖','💩','🙈','🙉','🙊','🐵','🐶',
  '🐱','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸',
  '👍','👎','👏','🙌','🤝','✌️','🤞','🤟','🤘','👌',
  '❤️','🧡','💛','💚','💙','💜','🖤','🤍','🤎','💔',
  '🔥','⭐','✨','💫','🎉','🎊','💯','✅','🚀','🌈'
];

function initEmojiPicker() {
  const grid = $('#emoji-grid');
  grid.innerHTML = EMOJIS.map(e => `<span>${e}</span>`).join('');
  grid.querySelectorAll('span').forEach(span => {
    span.addEventListener('click', () => {
      messageInput.value += span.textContent;
      messageInput.focus();
      emojiPicker.classList.add('hidden');
    });
  });
}

function initStickerPicker() {
  const grid = $('#sticker-grid');
  grid.innerHTML = STICKERS.map(s => `<span data-sticker="${s}">${s}</span>`).join('');
  grid.querySelectorAll('span').forEach(span => {
    span.addEventListener('click', () => {
      sendSticker(span.dataset.sticker);
      stickerPicker.classList.add('hidden');
    });
  });
}

// ========== NOTIFICATIONS ==========
function notify(title, body) {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'granted') {
    new Notification(title, { body, icon: '/icon.svg' });
  } else if (Notification.permission !== 'denied') {
    Notification.requestPermission();
  }
}

// ========== SOUNDS (Web Audio) ==========
const Sounds = {
  ctx: null,
  enabled: true,
  volume: 0.7,

  load() {
    const s = JSON.parse(localStorage.getItem('tale_settings') || '{}');
    this.enabled = s.sound !== false;
    this.volume = (s.volume != null ? s.volume : 70) / 100;
  },

  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  },

  tone(freq, duration, type = 'sine', gain = 1) {
    if (!this.enabled) return;
    this.ensure();
    if (!this.ctx) return;
    const t0 = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(this.volume * gain * 0.25, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  },

  send() {
    this.tone(660, 0.08, 'sine', 0.9);
    setTimeout(() => this.tone(880, 0.1, 'sine', 0.7), 70);
  },
  receive() {
    this.tone(520, 0.12, 'triangle', 0.8);
    setTimeout(() => this.tone(390, 0.15, 'triangle', 0.6), 90);
  },
  call() {
    this.tone(440, 0.2, 'square', 0.5);
    setTimeout(() => this.tone(554, 0.2, 'square', 0.5), 250);
    setTimeout(() => this.tone(440, 0.2, 'square', 0.5), 500);
  },
  accept() {
    this.tone(523, 0.1, 'sine', 0.8);
    setTimeout(() => this.tone(659, 0.12, 'sine', 0.8), 100);
    setTimeout(() => this.tone(784, 0.18, 'sine', 0.7), 200);
  },
  error() {
    this.tone(200, 0.2, 'sawtooth', 0.5);
  },
  click() {
    this.tone(800, 0.04, 'square', 0.3);
  }
};
Sounds.load();

// ========== SETTINGS ==========
function loadSettings() {
  const s = JSON.parse(localStorage.getItem('tale_settings') || '{}');
  const theme = s.theme || 'crimson';
  const wall = s.wall || 'default';
  document.body.dataset.theme = theme === 'crimson' ? '' : theme;
  if (theme === 'crimson') document.body.removeAttribute('data-theme');
  else document.body.setAttribute('data-theme', theme);

  const chatArea = document.querySelector('.chat-area');
  if (chatArea) {
    if (wall === 'default') chatArea.removeAttribute('data-wall');
    else chatArea.setAttribute('data-wall', wall);
  }

  document.body.classList.toggle('glow-on', s.glow !== false);
  document.body.classList.toggle('no-anim', s.anim === false);

  Sounds.enabled = s.sound !== false;
  Sounds.volume = (s.volume != null ? s.volume : 70) / 100;

  // UI sync
  $$('#theme-options .theme-swatch').forEach(b => {
    b.classList.toggle('active', b.dataset.theme === theme);
  });
  $$('#wallpaper-options .theme-swatch').forEach(b => {
    b.classList.toggle('active', b.dataset.wall === wall);
  });
  const se = $('#sound-enabled');
  if (se) se.checked = s.sound !== false;
  const sv = $('#sound-volume');
  if (sv) sv.value = s.volume != null ? s.volume : 70;
  const ae = $('#anim-enabled');
  if (ae) ae.checked = s.anim !== false;
  const ge = $('#glow-enabled');
  if (ge) ge.checked = s.glow !== false;
}

function saveSettings(partial) {
  const s = JSON.parse(localStorage.getItem('tale_settings') || '{}');
  Object.assign(s, partial);
  localStorage.setItem('tale_settings', JSON.stringify(s));
  loadSettings();
}

// ========== AUTH UI ==========
function showAuth() {
  appScreen.classList.add('fade-out');
  setTimeout(() => {
    appScreen.classList.add('hidden');
    appScreen.classList.remove('fade-out', 'fade-in');
    authScreen.classList.remove('hidden');
    authScreen.classList.add('fade-in');
    currentUser = null;
  }, 280);
}

function applyAvatarFrame(el, frameId) {
  if (!el) return;
  el.className = el.className
    .split(' ')
    .filter(c => c && !c.startsWith('frame-'))
    .join(' ');
  el.classList.add('avatar');
  if (el.classList.contains('large') || el.id === 'profile-avatar') {
    // keep large if present
  }
  if (el.id === 'profile-avatar') el.classList.add('large');
  el.classList.add('frame-' + (frameId || 'none'));
}

function formatMinutes(m) {
  m = Math.floor(m || 0);
  if (m < 60) return m + ' мин';
  const h = Math.floor(m / 60);
  const mins = m % 60;
  if (h < 24) return h + ' ч ' + mins + ' мин';
  const d = Math.floor(h / 24);
  return d + ' д ' + (h % 24) + ' ч';
}

function setProfile(profile) {
  if (!profile) return;
  currentProfile = profile;
  currentUser = profile.username;
  currentAvatarColor = profile.avatarColor;
  const av = $('#current-avatar');
  if (av) {
    av.textContent = getAvatarLetter(profile.username);
    av.style.background = profile.avatarColor;
    applyAvatarFrame(av, profile.frame);
  }
  const un = $('#current-username');
  if (un) un.textContent = profile.username;
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (!socket.connected || !currentUser) return;
    socket.emit('heartbeat', (res) => {
      if (res && res.ok && res.profile) {
        const prev = currentProfile;
        setProfile(res.profile);
        // уведомление о новом разблокированном предмете
        if (prev) {
          const newF = (res.profile.unlockedFrames || []).filter(id => !(prev.unlockedFrames || []).includes(id));
          const newB = (res.profile.unlockedBanners || []).filter(id => !(prev.unlockedBanners || []).includes(id));
          if (newF.length || newB.length) {
            notify('TALE', 'Новая награда за время в мессенджере!');
            Sounds.accept();
          }
        }
      }
    });
  }, 60000);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function renderProfileModal() {
  if (!currentProfile) return;
  const p = currentProfile;
  const ban = $('#profile-banner');
  ban.className = 'profile-banner banner-' + (p.banner || 'default');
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
    return `<div class="cosmetic-cell">
      <button type="button" class="cosmetic-item ${active ? 'active' : ''} ${unlocked ? '' : 'locked'}" data-type="frame" data-id="${f.id}" ${unlocked ? '' : 'disabled'}>
        <div class="mini-avatar frame-${f.id}" style="background:${p.avatarColor}">${getAvatarLetter(p.username)}</div>
        ${unlocked ? '' : '<div class="lock">🔒</div>'}
      </button>
      <div class="cosmetic-label">${f.name}${f.min ? ' · ' + f.min + 'м' : ''}</div>
    </div>`;
  }).join('');

  const bansEl = $('#profile-banners');
  bansEl.innerHTML = (p.banners || []).map(b => {
    const unlocked = (p.unlockedBanners || []).includes(b.id);
    const active = p.banner === b.id;
    return `<div class="cosmetic-cell">
      <button type="button" class="cosmetic-item ${active ? 'active' : ''} ${unlocked ? '' : 'locked'}" data-type="banner" data-id="${b.id}" ${unlocked ? '' : 'disabled'}>
        <div class="mini-banner banner-${b.id}"></div>
        ${unlocked ? '' : '<div class="lock">🔒</div>'}
      </button>
      <div class="cosmetic-label">${b.name}${b.min ? ' · ' + b.min + 'м' : ''}</div>
    </div>`;
  }).join('');

  framesEl.querySelectorAll('.cosmetic-item:not(.locked)').forEach(btn => {
    btn.onclick = () => equipCosmetic(btn.dataset.type, btn.dataset.id);
  });
  bansEl.querySelectorAll('.cosmetic-item:not(.locked)').forEach(btn => {
    btn.onclick = () => equipCosmetic(btn.dataset.type, btn.dataset.id);
  });
}

function equipCosmetic(type, id) {
  socket.emit('equip_cosmetic', { type, id }, (res) => {
    if (res.error) {
      alert(res.error);
      return;
    }
    if (res.profile) {
      setProfile(res.profile);
      renderProfileModal();
      Sounds.click();
    }
  });
}

function showApp() {
  authScreen.classList.add('fade-out');
  setTimeout(() => {
    authScreen.classList.add('hidden');
    authScreen.classList.remove('fade-out', 'fade-in');
    appScreen.classList.remove('hidden');
    appScreen.classList.add('fade-in');
    if (currentProfile) setProfile(currentProfile);
    else {
      $('#current-username').textContent = currentUser;
      const av = $('#current-avatar');
      av.textContent = getAvatarLetter(currentUser);
      av.style.background = currentAvatarColor;
    }
    renderChatsList();
    clearChat();
    startHeartbeat();
  }, 280);
}

// ========== CHATS ==========
function renderChatsList(filter = '') {
  const entries = Object.entries(chats)
    .filter(([id, chat]) => !filter || chat.name.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => (b[1].lastTime || 0) - (a[1].lastTime || 0));

  if (entries.length === 0) {
    chatsList.innerHTML = `
      <div style="padding:40px 20px;text-align:center;color:var(--text-secondary);font-size:14px;">
        ${filter ? 'Ничего не найдено' : 'Пока нет чатов.<br>Создайте первый!'}
      </div>`;
    return;
  }

  chatsList.innerHTML = entries.map(([id, chat]) => {
    const isOnline = chat.type !== 'group' && onlineUsers.includes(chat.name);
    const isGroup = chat.type === 'group';
    return `
      <div class="chat-item ${id === activeChatId ? 'active' : ''}" data-chat-id="${id}">
        <div class="avatar" style="background:${chat.avatarColor || '#00a884'}">${isGroup ? '👥' : getAvatarLetter(chat.name)}</div>
        ${isOnline ? '<div class="online-dot"></div>' : ''}
        <div class="info">
          <div class="name">${escapeHtml(chat.name)}${isGroup ? ' <span style="opacity:0.6;font-size:12px">группа</span>' : ''}</div>
          <div class="last-msg">${escapeHtml(chat.lastMsg || 'Нет сообщений')}</div>
        </div>
        <div class="time">${chat.lastTime ? formatDate(chat.lastTime) : ''}</div>
      </div>`;
  }).join('');

  $$('.chat-item').forEach(el => {
    el.addEventListener('click', () => openChat(el.dataset.chatId));
  });
}

function openChat(chatId) {
  activeChatId = chatId;
  const chat = chats[chatId];
  if (!chat) return;

  activeChatName = chat.name;
  activeChatType = chat.type || 'private';

  $('#chat-name').textContent = chat.name;
  const av = $('#chat-avatar');
  av.textContent = activeChatType === 'group' ? '👥' : getAvatarLetter(chat.name);
  av.style.background = chat.avatarColor || '#00a884';

  if (activeChatType === 'group') {
    const count = (chat.members || []).length;
    $('#chat-meta').textContent = count + ' участников';
    $('#chat-meta').style.color = 'var(--text-secondary)';
    $('#call-buttons').classList.add('hidden');
  } else {
    const isOnline = onlineUsers.includes(chat.name);
    $('#chat-meta').textContent = isOnline ? 'в сети' : 'не в сети';
    $('#chat-meta').style.color = isOnline ? 'var(--accent)' : 'var(--text-secondary)';
    $('#call-buttons').classList.remove('hidden');
  }

  inputArea.classList.remove('hidden');
  appScreen.classList.add('chat-open');

  socket.emit('get_messages', { chatId }, (res) => {
    if (res.ok) renderMessages(res.messages);
  });

  renderChatsList($('#search-chats').value);
  setTimeout(() => messageInput.focus(), 50);
}

function clearChat() {
  activeChatId = null;
  activeChatName = null;
  activeChatType = null;
  pendingFile = null;
  filePreview.classList.add('hidden');
  stopRecording(false);
  messagesEl.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">💬</div>
      <p>Выберите чат или создайте новый</p>
    </div>`;
  inputArea.classList.add('hidden');
  $('#call-buttons').classList.add('hidden');
  $('#chat-name').textContent = 'Выберите чат';
  $('#chat-avatar').textContent = '#';
  $('#chat-avatar').style.background = 'var(--accent)';
  $('#chat-meta').textContent = '';
  appScreen.classList.remove('chat-open');
  emojiPicker.classList.add('hidden');
  stickerPicker.classList.add('hidden');
  renderChatsList($('#search-chats').value);
}

function renderMessageHtml(m) {
  let content = '';

  if (m.sticker) {
    content += `<div class="sticker">${m.sticker}</div>`;
  } else if (m.file && m.file.type && m.file.type.startsWith('audio/')) {
    content += `<div class="audio-msg"><audio controls src="${m.file.url}" preload="metadata"></audio></div>`;
    if (m.text) content += `<div class="text">${escapeHtml(m.text)}</div>`;
  } else {
    if (m.text) content += `<div class="text">${escapeHtml(m.text)}</div>`;
    if (m.file) {
      if (m.file.type && m.file.type.startsWith('image/')) {
        content += `<div class="file-attach"><img class="file-image" src="${m.file.url}" alt="${escapeHtml(m.file.name)}" loading="lazy" onclick="window.open('${m.file.url}','_blank')" /></div>`;
      } else {
        content += `<div class="file-attach"><a href="${m.file.url}" target="_blank" download>📎 ${escapeHtml(m.file.name || 'Файл')} (${formatSize(m.file.size || 0)})</a></div>`;
      }
    }
  }

  const showSender = activeChatType === 'group' && m.from !== currentUser;
  const canDelete = m.from === currentUser;

  return `
    <div class="message ${m.from === currentUser ? 'out' : 'in'}" data-msg-id="${m.id}">
      ${canDelete ? `<button class="delete-btn" title="Удалить" data-id="${m.id}">✕</button>` : ''}
      ${showSender ? `<div class="sender-name">${escapeHtml(m.from)}</div>` : ''}
      ${content}
      <div class="meta"><span>${formatTime(m.time)}</span></div>
    </div>`;
}

function renderMessages(msgs) {
  if (!msgs || msgs.length === 0) {
    messagesEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">👋</div>
        <p>Напишите первое сообщение</p>
      </div>`;
    return;
  }
  messagesEl.innerHTML = msgs.map(renderMessageHtml).join('');
  messagesEl.scrollTop = messagesEl.scrollHeight;
  bindDeleteButtons();
}

function appendMessage(msg) {
  const empty = messagesEl.querySelector('.empty-state');
  if (empty) messagesEl.innerHTML = '';
  messagesEl.insertAdjacentHTML('beforeend', renderMessageHtml(msg));
  messagesEl.scrollTop = messagesEl.scrollHeight;
  bindDeleteButtons();
}

function bindDeleteButtons() {
  messagesEl.querySelectorAll('.delete-btn').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const id = btn.dataset.id;
      if (!id || !activeChatId) return;
      if (!confirm('Удалить сообщение?')) return;
      socket.emit('delete_message', { chatId: activeChatId, messageId: id }, (res) => {
        if (res.error) alert(res.error);
      });
    };
  });
}

function removeMessageFromUI(messageId) {
  const el = messagesEl.querySelector(`[data-msg-id="${messageId}"]`);
  if (el) el.remove();
  if (!messagesEl.querySelector('.message')) {
    messagesEl.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">👋</div>
        <p>Напишите первое сообщение</p>
      </div>`;
  }
}

// ========== FILES & STICKERS ==========
async function uploadFile(file) {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/upload', { method: 'POST', body: form });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Ошибка загрузки');
  return data;
}

function sendSticker(sticker) {
  if (!activeChatId) return;
  socket.emit('send_message', {
    chatId: activeChatId,
    text: '',
    sticker
  }, (res) => {
    if (res.error) console.error(res.error);
  });
}

// ========== VOICE RECORDING ==========
async function startRecording() {
  if (mediaRecorder && mediaRecorder.state === 'recording') return;
  try {
    recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/ogg';
    mediaRecorder = new MediaRecorder(recordingStream, { mimeType: mime });

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) recordedChunks.push(e.data);
    };

    mediaRecorder.onstop = async () => {
      if (recordedChunks.length === 0) return;
      const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      const ext = blob.type.includes('ogg') ? 'ogg' : 'webm';
      const file = new File([blob], `voice_${Date.now()}.${ext}`, { type: blob.type });

      try {
        const fileData = await uploadFile(file);
        socket.emit('send_message', {
          chatId: activeChatId,
          text: '',
          file: { url: fileData.url, name: fileData.name, size: fileData.size, type: fileData.type }
        });
      } catch (err) {
        alert('Не удалось отправить голосовое: ' + err.message);
      }
    };

    mediaRecorder.start();
    recordingSeconds = 0;
    $('#recording-time').textContent = '0:00';
    recordingBar.classList.remove('hidden');
    inputArea.classList.add('hidden');
    $('#voice-btn').classList.add('recording');

    recordingTimer = setInterval(() => {
      recordingSeconds++;
      $('#recording-time').textContent = formatRecTime(recordingSeconds);
      if (recordingSeconds >= 120) stopRecording(true);
    }, 1000);
  } catch (err) {
    alert('Нет доступа к микрофону: ' + err.message);
  }
}

function stopRecording(send) {
  if (recordingTimer) {
    clearInterval(recordingTimer);
    recordingTimer = null;
  }
  $('#voice-btn').classList.remove('recording');
  recordingBar.classList.add('hidden');
  if (activeChatId) inputArea.classList.remove('hidden');

  if (mediaRecorder && mediaRecorder.state === 'recording') {
    if (!send) {
      mediaRecorder.ondataavailable = null;
      mediaRecorder.onstop = null;
      recordedChunks = [];
    }
    mediaRecorder.stop();
  }
  if (recordingStream) {
    recordingStream.getTracks().forEach(t => t.stop());
    recordingStream = null;
  }
  mediaRecorder = null;
}

// ========== WEBRTC ==========
const iceServers = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

async function startCall(isVideo) {
  if (!activeChatName || activeChatType === 'group') return;
  isVideoCall = isVideo;
  callTarget = activeChatName;

  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: isVideo });
    $('#local-video').srcObject = localStream;
    $('#local-video').style.display = isVideo ? 'block' : 'none';
    $('#camera-btn').classList.toggle('hidden', !isVideo);

    peerConnection = new RTCPeerConnection(iceServers);
    localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
    peerConnection.ontrack = (e) => { $('#remote-video').srcObject = e.streams[0]; };
    peerConnection.onicecandidate = (e) => {
      if (e.candidate) socket.emit('ice_candidate', { to: callTarget, candidate: e.candidate });
    };

    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);
    socket.emit('call_user', { to: callTarget, offer, isVideo });
    showCallScreen(callTarget, 'Вызов...');
  } catch (err) {
    alert('Не удалось получить доступ к микрофону/камере: ' + err.message);
    endCallCleanup();
  }
}

async function acceptCall(from, offer, isVideo) {
  isVideoCall = isVideo;
  callTarget = from;
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: isVideo });
    $('#local-video').srcObject = localStream;
    $('#local-video').style.display = isVideo ? 'block' : 'none';
    $('#camera-btn').classList.toggle('hidden', !isVideo);

    peerConnection = new RTCPeerConnection(iceServers);
    localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
    peerConnection.ontrack = (e) => { $('#remote-video').srcObject = e.streams[0]; };
    peerConnection.onicecandidate = (e) => {
      if (e.candidate) socket.emit('ice_candidate', { to: callTarget, candidate: e.candidate });
    };

    await peerConnection.setRemoteDescription(offer);
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    socket.emit('call_answer', { to: from, answer });
    incomingCall.classList.add('hidden');
    showCallScreen(from, 'Разговор');
  } catch (err) {
    alert('Не удалось получить доступ к микрофону/камере');
    socket.emit('call_rejected', { to: from });
    endCallCleanup();
  }
}

function showCallScreen(name, status) {
  callScreen.classList.remove('hidden');
  $('#call-name').textContent = name;
  $('#call-status').textContent = status;
  const av = $('#call-avatar');
  av.textContent = getAvatarLetter(name);
  const chatEntry = Object.values(chats).find(c => c.name === name);
  av.style.background = chatEntry?.avatarColor || '#00a884';
}

function endCallCleanup() {
  if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
  if (peerConnection) { peerConnection.close(); peerConnection = null; }
  $('#remote-video').srcObject = null;
  $('#local-video').srcObject = null;
  callScreen.classList.add('hidden');
  incomingCall.classList.add('hidden');
  callTarget = null;
  isMuted = false;
  isCameraOff = false;
  $('#mute-btn').textContent = '🎤';
  $('#camera-btn').textContent = '📷';
}

function endCall() {
  if (callTarget) socket.emit('end_call', { to: callTarget });
  endCallCleanup();
}

// ========== SOCKET EVENTS ==========
socket.on('connect', () => {
  serverStatus.textContent = '● Сервер подключён';
  serverStatus.className = 'server-status connected';
});

socket.on('disconnect', () => {
  serverStatus.textContent = '● Нет соединения с сервером';
  serverStatus.className = 'server-status error';
  if (currentUser) {
    $('#connection-status').textContent = 'нет сети';
    $('#connection-status').classList.remove('online');
  }
});

socket.on('online_users', (list) => {
  onlineUsers = list;
  if (currentUser) {
    renderChatsList($('#search-chats').value);
    if (activeChatName && activeChatType !== 'group') {
      const isOnline = onlineUsers.includes(activeChatName);
      $('#chat-meta').textContent = isOnline ? 'в сети' : 'не в сети';
      $('#chat-meta').style.color = isOnline ? 'var(--accent)' : 'var(--text-secondary)';
    }
  }
});

socket.on('new_message', ({ chatId, message }) => {
  if (chatId === activeChatId) {
    appendMessage(message);
    if (message.from !== currentUser) Sounds.receive();
    else Sounds.send();
  } else if (message.from !== currentUser) {
    Sounds.receive();
    const chat = chats[chatId];
    let body = message.text || '';
    if (message.sticker) body = '🎭 Стикер';
    else if (message.file) {
      if (message.file.type && message.file.type.startsWith('audio/')) body = '🎤 Голосовое';
      else if (message.file.type && message.file.type.startsWith('image/')) body = '🖼️ Фото';
      else body = '📎 Файл';
    }
    notify(chat ? chat.name : 'Новое сообщение', body);
  }
});

socket.on('message_deleted', ({ chatId, messageId }) => {
  if (chatId === activeChatId) {
    removeMessageFromUI(messageId);
  }
});

socket.on('chat_updated', ({ chatId, lastMsg, lastTime }) => {
  if (chats[chatId]) {
    chats[chatId].lastMsg = lastMsg;
    chats[chatId].lastTime = lastTime;
    renderChatsList($('#search-chats').value);
  }
});

socket.on('chat_created', ({ chatId, chat }) => {
  chats[chatId] = chat;
  renderChatsList($('#search-chats').value);
});

socket.on('incoming_call', ({ from, offer, isVideo }) => {
  incomingCall.classList.remove('hidden');
  $('#incoming-name').textContent = from;
  const av = $('#incoming-avatar');
  av.textContent = getAvatarLetter(from);
  const chatEntry = Object.values(chats).find(c => c.name === from);
  av.style.background = chatEntry?.avatarColor || '#00a884';
  incomingCall._offer = offer;
  incomingCall._from = from;
  incomingCall._isVideo = isVideo;
  Sounds.call();
});

socket.on('call_answered', async ({ answer }) => {
  if (peerConnection) {
    await peerConnection.setRemoteDescription(answer);
    $('#call-status').textContent = 'Разговор';
  }
});

socket.on('ice_candidate', async ({ candidate }) => {
  if (peerConnection && candidate) {
    try { await peerConnection.addIceCandidate(candidate); } catch (e) {}
  }
});

socket.on('call_ended', () => endCallCleanup());
socket.on('call_rejected', () => { endCallCleanup(); alert('Звонок отклонён'); });

socket.on('force_logout', ({ reason }) => {
  alert(reason || 'Вы вышли');
  socket.disconnect();
  showAuth();
});

// ========== UI EVENTS ==========
const phoneForm = $('#phone-form');
const phoneError = $('#phone-error');
const phoneHint = $('#phone-hint');

$$('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    $$('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    const which = tab.dataset.tab;
    loginForm.classList.toggle('hidden', which !== 'login');
    registerForm.classList.toggle('hidden', which !== 'register');
    phoneForm.classList.toggle('hidden', which !== 'phone');
    loginError.textContent = '';
    registerError.textContent = '';
    if (phoneError) phoneError.textContent = '';
  });
});

// Телефон: запрос кода
$('#phone-send-code')?.addEventListener('click', () => {
  const phone = $('#phone-number').value.trim();
  if (!phone) {
    phoneError.textContent = 'Введите номер';
    return;
  }
  phoneError.textContent = '';
  socket.emit('phone_request_code', { phone }, (res) => {
    if (res.error) {
      phoneError.textContent = res.error;
      return;
    }
    $('#code-group').classList.remove('hidden');
    $('#phone-username-group')?.classList.remove('hidden');
    $('#phone-username-hint')?.classList.remove('hidden');
    $('#phone-verify-btn').classList.remove('hidden');
    $('#phone-send-code').classList.add('hidden');
    phoneHint.textContent = res.message || 'Введите код из SMS';
    setTimeout(() => $('#phone-code').focus(), 50);
  });
});

function isValidUsername(name) {
  const n = String(name || '').trim();
  return /^[a-zA-Z0-9_]{4,20}$/.test(n) && /[a-zA-Z]/.test(n);
}

phoneForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  const phone = $('#phone-number').value.trim();
  const code = $('#phone-code').value.trim();
  const username = ($('#phone-username')?.value || '').trim();
  if (!code) {
    phoneError.textContent = 'Введите код';
    return;
  }
  // username нужен при первой регистрации по телефону
  if (username && !isValidUsername(username)) {
    phoneError.textContent = 'Username: латиница, цифры и _, от 4 символов, хотя бы одна буква';
    return;
  }
  socket.emit('phone_verify', { phone, code, username }, (res) => {
    if (res.error) {
      phoneError.textContent = res.error;
      if (res.needUsername) {
        $('#phone-username-group')?.classList.remove('hidden');
        $('#phone-username-hint')?.classList.remove('hidden');
        $('#phone-username')?.focus();
      }
      return;
    }
    setProfile(res.user);
    chats = res.chats || {};
    onlineUsers = res.online || [];
    showApp();
  });
});

loginForm.addEventListener('submit', (e) => {
  e.preventDefault();
  socket.emit('login', {
    username: $('#login-username').value,
    password: $('#login-password').value
  }, (res) => {
    if (res.error) { loginError.textContent = res.error; return; }
    setProfile(res.user);
    chats = res.chats || {};
    onlineUsers = res.online || [];
    showApp();
  });
});

registerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const username = $('#reg-username').value.trim();
  const password = $('#reg-password').value;
  if (!isValidUsername(username)) {
    registerError.textContent = 'Username: латиница, цифры и _, от 4 до 20, хотя бы одна буква';
    return;
  }
  if (password !== $('#reg-password2').value) {
    registerError.textContent = 'Пароли не совпадают';
    return;
  }
  socket.emit('register', { username, password }, (res) => {
    if (res.error) { registerError.textContent = res.error; return; }
    socket.emit('login', { username, password }, (loginRes) => {
      if (loginRes.error) { registerError.textContent = loginRes.error; return; }
      setProfile(loginRes.user);
      chats = loginRes.chats || {};
      onlineUsers = loginRes.online || [];
      showApp();
    });
  });
});

$('#logout-btn').addEventListener('click', () => {
  stopHeartbeat();
  currentProfile = null;
  socket.disconnect();
  showAuth();
  loginForm.reset();
  registerForm.reset();
});

$('#open-profile')?.addEventListener('click', () => {
  if (!currentProfile) return;
  renderProfileModal();
  $('#profile-modal')?.classList.remove('hidden');
  Sounds.click();
});
$('#close-profile')?.addEventListener('click', () => {
  $('#profile-modal')?.classList.add('hidden');
});

$('#new-chat-btn').addEventListener('click', () => {
  newChatModal.classList.remove('hidden');
  $('#new-chat-username').value = '';
  $('#new-chat-error').textContent = '';
  setTimeout(() => $('#new-chat-username').focus(), 50);
});
$('#cancel-new-chat').addEventListener('click', () => newChatModal.classList.add('hidden'));
$('#create-chat').addEventListener('click', () => {
  const name = $('#new-chat-username').value.trim();
  if (!name) return;
  socket.emit('create_chat', { otherUsername: name }, (res) => {
    if (res.error) { $('#new-chat-error').textContent = res.error; return; }
    chats[res.chatId] = res.chat;
    newChatModal.classList.add('hidden');
    renderChatsList();
    openChat(res.chatId);
  });
});
$('#new-chat-username').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#create-chat').click();
});

$('#new-group-btn').addEventListener('click', () => {
  newGroupModal.classList.remove('hidden');
  $('#group-name').value = '';
  $('#group-members').value = '';
  $('#new-group-error').textContent = '';
  setTimeout(() => $('#group-name').focus(), 50);
});
$('#cancel-new-group').addEventListener('click', () => newGroupModal.classList.add('hidden'));
$('#create-group').addEventListener('click', () => {
  const name = $('#group-name').value.trim();
  const membersRaw = $('#group-members').value.trim();
  const members = membersRaw ? membersRaw.split(',').map(s => s.trim()).filter(Boolean) : [];
  socket.emit('create_group', { name, members }, (res) => {
    if (res.error) { $('#new-group-error').textContent = res.error; return; }
    chats[res.chatId] = res.chat;
    newGroupModal.classList.add('hidden');
    renderChatsList();
    openChat(res.chatId);
  });
});

messageForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = messageInput.value.trim();
  if ((!text && !pendingFile) || !activeChatId) return;

  let fileData = null;
  if (pendingFile) {
    try {
      fileData = await uploadFile(pendingFile);
    } catch (err) {
      alert('Ошибка загрузки файла: ' + err.message);
      return;
    }
  }

  socket.emit('send_message', {
    chatId: activeChatId,
    text,
    file: fileData ? { url: fileData.url, name: fileData.name, size: fileData.size, type: fileData.type } : null
  }, (res) => {
    if (res.error) console.error(res.error);
  });

  messageInput.value = '';
  pendingFile = null;
  filePreview.classList.add('hidden');
  emojiPicker.classList.add('hidden');
  stickerPicker.classList.add('hidden');
});

$('#search-chats').addEventListener('input', (e) => renderChatsList(e.target.value));
$('#back-btn').addEventListener('click', clearChat);

$('#emoji-btn').addEventListener('click', () => {
  stickerPicker.classList.add('hidden');
  emojiPicker.classList.toggle('hidden');
});

$('#sticker-btn').addEventListener('click', () => {
  emojiPicker.classList.add('hidden');
  stickerPicker.classList.toggle('hidden');
});

$('#attach-btn').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  pendingFile = file;
  $('#file-preview-name').textContent = '📎 ' + file.name + ' (' + formatSize(file.size) + ')';
  filePreview.classList.remove('hidden');
  e.target.value = '';
});
$('#file-preview-cancel').addEventListener('click', () => {
  pendingFile = null;
  filePreview.classList.add('hidden');
});

$('#voice-btn').addEventListener('click', () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    stopRecording(true);
  } else {
    startRecording();
  }
});
$('#cancel-recording').addEventListener('click', () => stopRecording(false));
$('#send-recording').addEventListener('click', () => stopRecording(true));

$('#voice-call-btn').addEventListener('click', () => startCall(false));
$('#video-call-btn').addEventListener('click', () => startCall(true));
$('#end-call-btn').addEventListener('click', endCall);
$('#reject-call-btn').addEventListener('click', () => {
  if (incomingCall._from) socket.emit('call_rejected', { to: incomingCall._from });
  endCallCleanup();
});
$('#accept-call-btn').addEventListener('click', () => {
  if (incomingCall._from && incomingCall._offer) {
    Sounds.accept();
    acceptCall(incomingCall._from, incomingCall._offer, incomingCall._isVideo);
  }
});
$('#mute-btn').addEventListener('click', () => {
  if (!localStream) return;
  isMuted = !isMuted;
  localStream.getAudioTracks().forEach(t => t.enabled = !isMuted);
  $('#mute-btn').textContent = isMuted ? '🔇' : '🎤';
});
$('#camera-btn').addEventListener('click', () => {
  if (!localStream) return;
  isCameraOff = !isCameraOff;
  localStream.getVideoTracks().forEach(t => t.enabled = !isCameraOff);
  $('#camera-btn').textContent = isCameraOff ? '🚫' : '📷';
});

// ========== SETTINGS UI ==========
$('#settings-btn')?.addEventListener('click', () => {
  loadSettings();
  $('#settings-modal')?.classList.remove('hidden');
  Sounds.click();
});
$('#close-settings')?.addEventListener('click', () => {
  $('#settings-modal')?.classList.add('hidden');
  Sounds.click();
});
$$('#theme-options .theme-swatch').forEach(btn => {
  btn.addEventListener('click', () => {
    saveSettings({ theme: btn.dataset.theme });
    Sounds.click();
  });
});
$$('#wallpaper-options .theme-swatch').forEach(btn => {
  btn.addEventListener('click', () => {
    saveSettings({ wall: btn.dataset.wall });
    Sounds.click();
  });
});
$('#sound-enabled')?.addEventListener('change', (e) => {
  saveSettings({ sound: e.target.checked });
});
$('#sound-volume')?.addEventListener('input', (e) => {
  saveSettings({ volume: Number(e.target.value) });
});
$('#test-sound')?.addEventListener('click', () => {
  Sounds.enabled = true;
  Sounds.send();
  setTimeout(() => Sounds.receive(), 300);
  setTimeout(() => Sounds.accept(), 700);
});
$('#anim-enabled')?.addEventListener('change', (e) => {
  saveSettings({ anim: e.target.checked });
});
$('#glow-enabled')?.addEventListener('change', (e) => {
  saveSettings({ glow: e.target.checked });
});

// ========== START ==========
loadSettings();
initEmojiPicker();
initStickerPicker();
if ('Notification' in window && Notification.permission === 'default') {
  Notification.requestPermission();
}

// PWA
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
if (window.matchMedia('(display-mode: browser)').matches) {
  const hint = $('#install-hint');
  if (hint && /Android/i.test(navigator.userAgent)) {
    hint.style.display = 'block';
  }
}

// Настройка адреса сервера (для телефона / APK)
const serverUrlInput = $('#server-url-input');
if (serverUrlInput) {
  serverUrlInput.value = SERVER_URL;
}
$('#toggle-server-cfg')?.addEventListener('click', () => {
  $('#server-cfg-panel')?.classList.toggle('hidden');
});
$('#save-server-url')?.addEventListener('click', () => {
  let url = ($('#server-url-input')?.value || '').trim().replace(/\/$/, '');
  if (!url) {
    alert('Введите адрес, например http://192.168.1.10:3000');
    return;
  }
  if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
  localStorage.setItem('tale_server_url', url);
  SERVER_URL = url;
  try { socket.disconnect(); } catch (e) {}
  socket = io(SERVER_URL, { autoConnect: false });
  // переподключаем обработчики заново — проще перезагрузить
  location.reload();
});

serverStatus.textContent = 'Подключение к ' + SERVER_URL + '...';
socket.connect();

setTimeout(() => {
  if (!socket.connected) {
    serverStatus.textContent = '● Нет связи с ' + SERVER_URL + '. Укажи адрес сервера ⚙';
    serverStatus.className = 'server-status error';
    $('#server-cfg-panel')?.classList.remove('hidden');
  }
}, 3500);
