const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

// ========== ПАПКИ ==========
const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

[DATA_DIR, UPLOADS_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOADS_DIR));

// ========== ХРАНИЛИЩЕ (JSON-файлы) ==========
function loadJSON(name, def = {}) {
  const file = path.join(DATA_DIR, name + '.json');
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {}
  return def;
}

function saveJSON(name, data) {
  const file = path.join(DATA_DIR, name + '.json');
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

let users = loadJSON('users', {});
let chats = loadJSON('chats', {});
let messages = loadJSON('messages', {});
let groups = loadJSON('groups', {});

const online = new Map();
const phoneCodes = new Map(); // phone -> { code, expires }

function persist() {
  saveJSON('users', users);
  saveJSON('chats', chats);
  saveJSON('messages', messages);
  saveJSON('groups', groups);
}

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

// Юзернейм: латиница, цифры и _, минимум 4
function validateUsername(username) {
  const name = String(username || '').trim();
  if (name.length < 4) return { error: 'Юзернейм не короче 4 символов' };
  if (name.length > 20) return { error: 'Юзернейм не длиннее 20 символов' };
  if (!/^[a-zA-Z0-9_]+$/.test(name)) {
    return { error: 'Только латиница (a–z), цифры и _' };
  }
  if (!/[a-zA-Z]/.test(name)) {
    return { error: 'В юзернейме должна быть хотя бы одна буква' };
  }
  return { ok: true, username: name };
}

// ========== УТИЛИТЫ ==========
function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h) + str.charCodeAt(i);
    h |= 0;
  }
  return h.toString(16);
}

function chatIdBetween(u1, u2) {
  return [u1, u2].sort().join('__');
}

function getAvatarColor(name) {
  const colors = [
    '#00a884', '#e91e63', '#9c27b0', '#673ab7',
    '#3f51b5', '#2196f3', '#00bcd4', '#009688',
    '#4caf50', '#ff9800', '#ff5722', '#795548'
  ];
  let h = 0;
  for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
  return colors[Math.abs(h) % colors.length];
}

function ensureUserChats(username) {
  if (!chats[username]) chats[username] = {};
}

// ========== КОСМЕТИКА (время в мессенджере) ==========
// minutes required to unlock
const FRAMES = [
  { id: 'none', name: 'Без рамки', min: 0, className: 'frame-none' },
  { id: 'bronze', name: 'Бронза', min: 5, className: 'frame-bronze' },
  { id: 'silver', name: 'Серебро', min: 20, className: 'frame-silver' },
  { id: 'gold', name: 'Золото', min: 60, className: 'frame-gold' },
  { id: 'ruby', name: 'Рубин', min: 180, className: 'frame-ruby' },
  { id: 'obsidian', name: 'Обсидиан', min: 600, className: 'frame-obsidian' },
  { id: 'legend', name: 'Легенда', min: 1440, className: 'frame-legend' }
];

const BANNERS = [
  { id: 'default', name: 'Тень', min: 0, className: 'banner-default' },
  { id: 'embers', name: 'Угли', min: 10, className: 'banner-embers' },
  { id: 'crimson', name: 'Багрец', min: 30, className: 'banner-crimson' },
  { id: 'aurora', name: 'Аврора', min: 90, className: 'banner-aurora' },
  { id: 'void', name: 'Бездна', min: 300, className: 'banner-void' },
  { id: 'phoenix', name: 'Феникс', min: 900, className: 'banner-phoenix' }
];

function getUserKey(username) {
  return String(username || '').toLowerCase();
}

function ensureUserMeta(user) {
  if (user.totalMinutes == null) user.totalMinutes = 0;
  if (!user.frame) user.frame = 'none';
  if (!user.banner) user.banner = 'default';
  return user;
}

function unlockedIds(list, minutes) {
  return list.filter(i => minutes >= i.min).map(i => i.id);
}

function publicProfile(user) {
  ensureUserMeta(user);
  const mins = Math.floor(user.totalMinutes || 0);
  return {
    username: user.username,
    avatarColor: user.avatarColor,
    totalMinutes: mins,
    frame: user.frame || 'none',
    banner: user.banner || 'default',
    unlockedFrames: unlockedIds(FRAMES, mins),
    unlockedBanners: unlockedIds(BANNERS, mins),
    frames: FRAMES,
    banners: BANNERS
  };
}

// ========== ЗАГРУЗКА ФАЙЛОВ ==========
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '';
    cb(null, uuidv4() + ext);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = /\.(jpg|jpeg|png|gif|webp|pdf|doc|docx|xls|xlsx|txt|zip|rar|mp3|ogg|wav|webm|mp4|m4a)$/i;
    if (allowed.test(path.extname(file.originalname)) || (file.mimetype && file.mimetype.startsWith('audio/'))) {
      cb(null, true);
    } else {
      cb(new Error('Тип файла не поддерживается'));
    }
  }
});

app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Файл не получен' });
  res.json({
    ok: true,
    url: '/uploads/' + req.file.filename,
    name: req.file.originalname,
    size: req.file.size,
    type: req.file.mimetype
  });
});

// ========== SOCKET.IO ==========
io.on('connection', (socket) => {
  let currentUser = null;

  socket.on('register', ({ username, password }, cb) => {
    const v = validateUsername(username);
    if (v.error) return cb({ error: v.error });
    const cleanName = v.username;
    const key = cleanName.toLowerCase();
    if ((password || '').length < 3) return cb({ error: 'Пароль слишком короткий' });
    if (users[key]) return cb({ error: 'Такой юзернейм уже занят' });

    users[key] = {
      username: cleanName,
      passwordHash: hash(password),
      avatarColor: getAvatarColor(cleanName)
    };
    ensureUserChats(cleanName);
    persist();
    cb({ ok: true });
  });

  socket.on('login', ({ username, password }, cb) => {
    const key = (username || '').toLowerCase().trim();
    const user = users[key];
    if (!user || user.passwordHash !== hash(password)) {
      return cb({ error: 'Неверное имя или пароль' });
    }

    if (online.has(user.username)) {
      const oldId = online.get(user.username);
      io.to(oldId).emit('force_logout', { reason: 'Вход с другого устройства' });
    }

    ensureUserMeta(user);
    persist();
    currentUser = user.username;
    online.set(currentUser, socket.id);
    socket.join(currentUser);

    Object.entries(groups).forEach(([gid, g]) => {
      if (g.members.includes(currentUser)) {
        socket.join(gid);
      }
    });

    const onlineList = Array.from(online.keys());
    io.emit('online_users', onlineList);

    cb({
      ok: true,
      user: publicProfile(user),
      chats: chats[currentUser] || {},
      online: onlineList
    });
  });

  // ----- Начисление времени (раз в минуту с клиента) -----
  socket.on('heartbeat', (cb) => {
    if (!currentUser) return cb && cb({ error: 'Не авторизован' });
    const key = getUserKey(currentUser);
    const user = users[key];
    if (!user) return cb && cb({ error: 'Нет пользователя' });
    ensureUserMeta(user);
    user.totalMinutes = (user.totalMinutes || 0) + 1;
    persist();
    cb && cb({ ok: true, profile: publicProfile(user) });
  });

  socket.on('get_profile', ({ username } = {}, cb) => {
    const key = getUserKey(username || currentUser);
    const user = users[key];
    if (!user) return cb({ error: 'Пользователь не найден' });
    cb({ ok: true, profile: publicProfile(user) });
  });

  socket.on('equip_cosmetic', ({ type, id }, cb) => {
    if (!currentUser) return cb({ error: 'Не авторизован' });
    const key = getUserKey(currentUser);
    const user = users[key];
    if (!user) return cb({ error: 'Нет пользователя' });
    ensureUserMeta(user);
    const mins = user.totalMinutes || 0;
    if (type === 'frame') {
      const item = FRAMES.find(f => f.id === id);
      if (!item || mins < item.min) return cb({ error: 'Рамка ещё не открыта' });
      user.frame = id;
    } else if (type === 'banner') {
      const item = BANNERS.find(b => b.id === id);
      if (!item || mins < item.min) return cb({ error: 'Баннер ещё не открыт' });
      user.banner = id;
    } else {
      return cb({ error: 'Неизвестный тип' });
    }
    persist();
    cb({ ok: true, profile: publicProfile(user) });
  });

  // ----- Телефон: запрос кода (демо) -----
  socket.on('phone_request_code', ({ phone }, cb) => {
    const p = normalizePhone(phone);
    if (p.length < 10) return cb({ error: 'Введите корректный номер' });

    // Демо-режим: код всегда 1234. Для продакшена подключите SMS.ru / Twilio
    const code = '1234';
    phoneCodes.set(p, { code, expires: Date.now() + 5 * 60 * 1000 });

    console.log(`\n📱 [TALE DEMO SMS] Номер: +${p}  Код: ${code}\n`);

    cb({
      ok: true,
      demo: true,
      message: 'Код отправлен (демо). Используйте 1234'
    });
  });

  // ----- Телефон: проверка кода и вход/регистрация -----
  socket.on('phone_verify', ({ phone, code, username }, cb) => {
    const p = normalizePhone(phone);
    const entry = phoneCodes.get(p);

    if (!entry || entry.expires < Date.now()) {
      return cb({ error: 'Код истёк. Запросите новый' });
    }
    if (String(code).trim() !== entry.code) {
      return cb({ error: 'Неверный код' });
    }

    // Ищем пользователя по телефону или создаём
    let user = Object.values(users).find(u => u.phone === p);
    if (!user) {
      const v = validateUsername(username);
      if (v.error) return cb({ error: v.error, needUsername: true });
      const cleanName = v.username;
      const key = cleanName.toLowerCase();
      if (users[key]) return cb({ error: 'Такой юзернейм уже занят', needUsername: true });

      users[key] = {
        username: cleanName,
        passwordHash: hash(p + '_phone'),
        avatarColor: getAvatarColor(cleanName),
        phone: p
      };
      ensureUserChats(cleanName);
      persist();
      user = users[key];
    }

    phoneCodes.delete(p);

    if (online.has(user.username)) {
      const oldId = online.get(user.username);
      io.to(oldId).emit('force_logout', { reason: 'Вход с другого устройства' });
    }

    ensureUserMeta(user);
    persist();
    currentUser = user.username;
    online.set(currentUser, socket.id);
    socket.join(currentUser);

    Object.entries(groups).forEach(([gid, g]) => {
      if (g.members.includes(currentUser)) socket.join(gid);
    });

    const onlineList = Array.from(online.keys());
    io.emit('online_users', onlineList);

    cb({
      ok: true,
      user: publicProfile(user),
      chats: chats[currentUser] || {},
      online: onlineList
    });
  });

  socket.on('create_chat', ({ otherUsername }, cb) => {
    if (!currentUser) return cb({ error: 'Не авторизован' });

    const key = (otherUsername || '').toLowerCase().trim();
    const other = users[key];
    if (!other) return cb({ error: 'Пользователь не найден' });
    if (other.username === currentUser) return cb({ error: 'Нельзя создать чат с собой' });

    const id = chatIdBetween(currentUser, other.username);
    ensureUserChats(currentUser);
    ensureUserChats(other.username);

    if (chats[currentUser][id]) return cb({ error: 'Чат уже существует' });

    chats[currentUser][id] = {
      name: other.username,
      type: 'private',
      lastMsg: '',
      lastTime: 0,
      avatarColor: other.avatarColor
    };
    chats[other.username][id] = {
      name: currentUser,
      type: 'private',
      lastMsg: '',
      lastTime: 0,
      avatarColor: users[currentUser.toLowerCase()].avatarColor
    };

    persist();
    io.to(other.username).emit('chat_created', { chatId: id, chat: chats[other.username][id] });
    cb({ ok: true, chatId: id, chat: chats[currentUser][id] });
  });

  socket.on('create_group', ({ name, members }, cb) => {
    if (!currentUser) return cb({ error: 'Не авторизован' });
    const groupName = (name || '').trim();
    if (groupName.length < 2) return cb({ error: 'Название группы слишком короткое' });

    const memberList = Array.isArray(members) ? members.map(m => m.trim()).filter(Boolean) : [];
    if (!memberList.includes(currentUser)) memberList.unshift(currentUser);

    for (const m of memberList) {
      if (!users[m.toLowerCase()]) {
        return cb({ error: `Пользователь «${m}» не найден` });
      }
    }

    const groupId = 'group_' + uuidv4().slice(0, 8);
    const avatarColor = getAvatarColor(groupName);

    groups[groupId] = {
      name: groupName,
      members: memberList,
      avatarColor,
      createdBy: currentUser,
      createdAt: Date.now()
    };

    memberList.forEach(member => {
      ensureUserChats(member);
      chats[member][groupId] = {
        name: groupName,
        type: 'group',
        lastMsg: '',
        lastTime: 0,
        avatarColor,
        members: memberList
      };
      if (online.has(member)) {
        const sid = online.get(member);
        io.sockets.sockets.get(sid)?.join(groupId);
      }
    });

    persist();

    memberList.forEach(member => {
      if (member !== currentUser) {
        io.to(member).emit('chat_created', {
          chatId: groupId,
          chat: chats[member][groupId]
        });
      }
    });

    cb({ ok: true, chatId: groupId, chat: chats[currentUser][groupId] });
  });

  socket.on('get_messages', ({ chatId }, cb) => {
    if (!currentUser) return cb({ error: 'Не авторизован' });
    const msgs = messages[chatId] || [];
    cb({ ok: true, messages: msgs });
  });

  socket.on('send_message', ({ chatId, text, file, sticker }, cb) => {
    if (!currentUser) return cb({ error: 'Не авторизован' });
    if ((!text || !text.trim()) && !file && !sticker) return cb({ error: 'Пустое сообщение' });

    const msg = {
      id: uuidv4(),
      from: currentUser,
      text: (text || '').trim(),
      time: Date.now()
    };
    if (file) {
      msg.file = {
        url: file.url,
        name: file.name,
        size: file.size,
        type: file.type
      };
    }
    if (sticker) {
      msg.sticker = sticker;
      msg.text = '';
    }

    if (!messages[chatId]) messages[chatId] = [];
    messages[chatId].push(msg);

    let recipients = [];
    if (chatId.startsWith('group_') && groups[chatId]) {
      recipients = groups[chatId].members;
    } else {
      recipients = chatId.split('__');
    }

    let preview = msg.text;
    if (msg.sticker) preview = '🎭 Стикер';
    else if (msg.file) {
      if (msg.file.type && msg.file.type.startsWith('image/')) preview = '🖼️ Фото';
      else if (msg.file.type && msg.file.type.startsWith('audio/')) preview = '🎤 Голосовое';
      else preview = '📎 ' + (msg.file.name || 'Файл');
    }

    recipients.forEach(uname => {
      ensureUserChats(uname);
      if (chats[uname] && chats[uname][chatId]) {
        chats[uname][chatId].lastMsg = preview;
        chats[uname][chatId].lastTime = msg.time;
      }
    });

    persist();

    if (chatId.startsWith('group_')) {
      io.to(chatId).emit('new_message', { chatId, message: msg });
      recipients.forEach(u => {
        io.to(u).emit('chat_updated', { chatId, lastMsg: preview, lastTime: msg.time });
      });
    } else {
      recipients.forEach(u => {
        io.to(u).emit('new_message', { chatId, message: msg });
        io.to(u).emit('chat_updated', { chatId, lastMsg: preview, lastTime: msg.time });
      });
    }

    cb({ ok: true, message: msg });
  });

  // Удаление сообщения (полностью, без «удалено»)
  socket.on('delete_message', ({ chatId, messageId }, cb) => {
    if (!currentUser) return cb({ error: 'Не авторизован' });
    if (!messages[chatId]) return cb({ error: 'Чат не найден' });

    const idx = messages[chatId].findIndex(m => m.id === messageId);
    if (idx === -1) return cb({ error: 'Сообщение не найдено' });

    const msg = messages[chatId][idx];
    if (msg.from !== currentUser) return cb({ error: 'Можно удалять только свои сообщения' });

    messages[chatId].splice(idx, 1);

    // Обновляем lastMsg если удалили последнее
    let recipients = [];
    if (chatId.startsWith('group_') && groups[chatId]) {
      recipients = groups[chatId].members;
    } else {
      recipients = chatId.split('__');
    }

    const last = messages[chatId][messages[chatId].length - 1];
    let preview = '';
    let lastTime = 0;
    if (last) {
      lastTime = last.time;
      if (last.sticker) preview = '🎭 Стикер';
      else if (last.file) {
        if (last.file.type && last.file.type.startsWith('image/')) preview = '🖼️ Фото';
        else if (last.file.type && last.file.type.startsWith('audio/')) preview = '🎤 Голосовое';
        else preview = '📎 ' + (last.file.name || 'Файл');
      } else preview = last.text || '';
    }

    recipients.forEach(uname => {
      if (chats[uname] && chats[uname][chatId]) {
        chats[uname][chatId].lastMsg = preview;
        chats[uname][chatId].lastTime = lastTime;
      }
    });

    persist();

    // Рассылаем удаление всем
    if (chatId.startsWith('group_')) {
      io.to(chatId).emit('message_deleted', { chatId, messageId });
      recipients.forEach(u => {
        io.to(u).emit('chat_updated', { chatId, lastMsg: preview, lastTime });
      });
    } else {
      recipients.forEach(u => {
        io.to(u).emit('message_deleted', { chatId, messageId });
        io.to(u).emit('chat_updated', { chatId, lastMsg: preview, lastTime });
      });
    }

    cb({ ok: true });
  });

  // WebRTC
  socket.on('call_user', ({ to, offer, isVideo }) => {
    if (!currentUser) return;
    io.to(to).emit('incoming_call', { from: currentUser, offer, isVideo: !!isVideo });
  });

  socket.on('call_answer', ({ to, answer }) => {
    if (!currentUser) return;
    io.to(to).emit('call_answered', { from: currentUser, answer });
  });

  socket.on('ice_candidate', ({ to, candidate }) => {
    if (!currentUser) return;
    io.to(to).emit('ice_candidate', { from: currentUser, candidate });
  });

  socket.on('end_call', ({ to }) => {
    if (!currentUser) return;
    io.to(to).emit('call_ended', { from: currentUser });
  });

  socket.on('call_rejected', ({ to }) => {
    if (!currentUser) return;
    io.to(to).emit('call_rejected', { from: currentUser });
  });

  socket.on('disconnect', () => {
    if (currentUser) {
      online.delete(currentUser);
      io.emit('online_users', Array.from(online.keys()));
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚀 TALE запущен: http://localhost:${PORT}`);
  console.log(`📁 Данные: data/   📎 Файлы: uploads/`);
  console.log(`📱 С телефона в той же Wi‑Fi: http://<IP-этого-ПК>:${PORT}`);
  console.log(`   Узнать IP: Windows → ipconfig | Mac/Linux → ip a / ifconfig\n`);
});
