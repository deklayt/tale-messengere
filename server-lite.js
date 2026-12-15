/**
 * TALE server (zero dependencies — pure Node.js)
 * Запуск: node server-lite.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = process.env.PORT || 3000;
const ROOT = path.join(__dirname, 'public');
const DATA = path.join(__dirname, 'data');
const UPLOADS = path.join(__dirname, 'uploads');

for (const d of [DATA, UPLOADS]) {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
}

function loadJSON(name, fallback) {
  const p = path.join(DATA, name + '.json');
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}
function saveJSON(name, data) {
  fs.writeFileSync(path.join(DATA, name + '.json'), JSON.stringify(data, null, 2));
}

let users = loadJSON('users', {});
let chats = loadJSON('chats', {});
let messages = loadJSON('messages', {});
let groups = loadJSON('groups', {});

const sessions = new Map(); // token -> username
const sseClients = new Map(); // username -> Set of response objects
const phoneCodes = new Map();

function persist() {
  saveJSON('users', users);
  saveJSON('chats', chats);
  saveJSON('messages', messages);
  saveJSON('groups', groups);
}

function hash(str) {
  return crypto.createHash('sha256').update(String(str)).digest('hex');
}

function validateUsername(username) {
  const name = String(username || '').trim();
  if (name.length < 4) return { error: 'Юзернейм не короче 4 символов' };
  if (name.length > 20) return { error: 'Юзернейм не длиннее 20 символов' };
  if (!/^[a-zA-Z0-9_]+$/.test(name)) return { error: 'Только латиница (a–z), цифры и _' };
  if (!/[a-zA-Z]/.test(name)) return { error: 'В юзернейме должна быть хотя бы одна буква' };
  return { ok: true, username: name };
}

function getAvatarColor(name) {
  const colors = ['#c1121f', '#e91e63', '#9c27b0', '#673ab7', '#3f51b5', '#2196f3', '#ff5722', '#795548'];
  let h = 0;
  for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
  return colors[Math.abs(h) % colors.length];
}

function ensureUserChats(username) {
  if (!chats[username]) chats[username] = {};
}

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

function ensureUserMeta(user) {
  if (user.totalMinutes == null) user.totalMinutes = 0;
  if (!user.frame) user.frame = 'none';
  if (!user.banner) user.banner = 'default';
  return user;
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
    unlockedFrames: FRAMES.filter(i => mins >= i.min).map(i => i.id),
    unlockedBanners: BANNERS.filter(i => mins >= i.min).map(i => i.id),
    frames: FRAMES,
    banners: BANNERS
  };
}

function chatIdBetween(a, b) {
  return [a, b].map(x => x.toLowerCase()).sort().join('__');
}

function broadcast(toUser, event, data) {
  const set = sseClients.get(toUser);
  if (!set) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try { res.write(payload); } catch (_) {}
  }
}

function mime(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.webm': 'audio/webm',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg'
  }[ext] || 'application/octet-stream';
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch { resolve({ _raw: raw }); }
    });
    req.on('error', reject);
  });
}

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  });
  res.end(body);
}

function getUser(req) {
  const auth = req.headers.authorization || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!token || !sessions.has(token)) return null;
  const username = sessions.get(token);
  const user = users[username.toLowerCase()];
  return user || null;
}

function createSession(username) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, username);
  return token;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
    });
    return res.end();
  }

  // ---------- API ----------
  if (pathname.startsWith('/api/')) {
    try {
      // health
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJSON(res, 200, { ok: true, name: 'TALE' });
      }

      // register
      if (pathname === '/api/register' && req.method === 'POST') {
        const body = await readBody(req);
        const v = validateUsername(body.username);
        if (v.error) return sendJSON(res, 400, { error: v.error });
        const key = v.username.toLowerCase();
        if ((body.password || '').length < 3) return sendJSON(res, 400, { error: 'Пароль слишком короткий' });
        if (users[key]) return sendJSON(res, 400, { error: 'Такой юзернейм уже занят' });
        users[key] = {
          username: v.username,
          passwordHash: hash(body.password),
          avatarColor: getAvatarColor(v.username),
          totalMinutes: 0,
          frame: 'none',
          banner: 'default'
        };
        ensureUserChats(v.username);
        persist();
        return sendJSON(res, 200, { ok: true });
      }

      // login
      if (pathname === '/api/login' && req.method === 'POST') {
        const body = await readBody(req);
        const key = String(body.username || '').toLowerCase().trim();
        const user = users[key];
        if (!user || user.passwordHash !== hash(body.password)) {
          return sendJSON(res, 401, { error: 'Неверное имя или пароль' });
        }
        ensureUserMeta(user);
        persist();
        const token = createSession(user.username);
        return sendJSON(res, 200, {
          ok: true,
          token,
          user: publicProfile(user),
          chats: chats[user.username] || {},
          online: Array.from(new Set(sessions.values()))
        });
      }

      // phone code (demo)
      if (pathname === '/api/phone/code' && req.method === 'POST') {
        const body = await readBody(req);
        const p = String(body.phone || '').replace(/\D/g, '');
        if (p.length < 10) return sendJSON(res, 400, { error: 'Введите корректный номер' });
        phoneCodes.set(p, { code: '1234', expires: Date.now() + 5 * 60 * 1000 });
        console.log(`\n📱 [TALE DEMO SMS] +${p} код: 1234\n`);
        return sendJSON(res, 200, { ok: true, demo: true, message: 'Код отправлен (демо). Используйте 1234' });
      }

      if (pathname === '/api/phone/verify' && req.method === 'POST') {
        const body = await readBody(req);
        const p = String(body.phone || '').replace(/\D/g, '');
        const entry = phoneCodes.get(p);
        if (!entry || entry.expires < Date.now()) return sendJSON(res, 400, { error: 'Код истёк' });
        if (String(body.code).trim() !== entry.code) return sendJSON(res, 400, { error: 'Неверный код' });

        let user = Object.values(users).find(u => u.phone === p);
        if (!user) {
          const v = validateUsername(body.username);
          if (v.error) return sendJSON(res, 400, { error: v.error, needUsername: true });
          const key = v.username.toLowerCase();
          if (users[key]) return sendJSON(res, 400, { error: 'Такой юзернейм уже занят', needUsername: true });
          users[key] = {
            username: v.username,
            passwordHash: hash(p + '_phone'),
            avatarColor: getAvatarColor(v.username),
            phone: p,
            totalMinutes: 0,
            frame: 'none',
            banner: 'default'
          };
          ensureUserChats(v.username);
          persist();
          user = users[key];
        }
        phoneCodes.delete(p);
        ensureUserMeta(user);
        const token = createSession(user.username);
        return sendJSON(res, 200, {
          ok: true,
          token,
          user: publicProfile(user),
          chats: chats[user.username] || {},
          online: Array.from(new Set(sessions.values()))
        });
      }

      // auth required below
      const user = getUser(req);

      if (pathname === '/api/me' && req.method === 'GET') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        return sendJSON(res, 200, {
          ok: true,
          user: publicProfile(user),
          chats: chats[user.username] || {},
          online: Array.from(new Set(sessions.values()))
        });
      }

      if (pathname === '/api/heartbeat' && req.method === 'POST') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        ensureUserMeta(user);
        user.totalMinutes = (user.totalMinutes || 0) + 1;
        persist();
        return sendJSON(res, 200, { ok: true, profile: publicProfile(user) });
      }

      if (pathname === '/api/equip' && req.method === 'POST') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        const body = await readBody(req);
        ensureUserMeta(user);
        const mins = user.totalMinutes || 0;
        if (body.type === 'frame') {
          const item = FRAMES.find(f => f.id === body.id);
          if (!item || mins < item.min) return sendJSON(res, 400, { error: 'Рамка ещё не открыта' });
          user.frame = body.id;
        } else if (body.type === 'banner') {
          const item = BANNERS.find(b => b.id === body.id);
          if (!item || mins < item.min) return sendJSON(res, 400, { error: 'Баннер ещё не открыт' });
          user.banner = body.id;
        } else return sendJSON(res, 400, { error: 'Неизвестный тип' });
        persist();
        return sendJSON(res, 200, { ok: true, profile: publicProfile(user) });
      }

      if (pathname === '/api/chats/create' && req.method === 'POST') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        const body = await readBody(req);
        const key = String(body.otherUsername || '').toLowerCase().trim();
        const other = users[key];
        if (!other) return sendJSON(res, 404, { error: 'Пользователь не найден' });
        if (other.username === user.username) return sendJSON(res, 400, { error: 'Нельзя создать чат с собой' });
        const id = chatIdBetween(user.username, other.username);
        ensureUserChats(user.username);
        ensureUserChats(other.username);
        const chatA = { id, name: other.username, type: 'private', avatarColor: other.avatarColor, lastMsg: '', lastTime: 0 };
        const chatB = { id, name: user.username, type: 'private', avatarColor: user.avatarColor, lastMsg: '', lastTime: 0 };
        chats[user.username][id] = chatA;
        chats[other.username][id] = chatB;
        if (!messages[id]) messages[id] = [];
        persist();
        broadcast(other.username, 'chat_created', { chatId: id, chat: chatB });
        return sendJSON(res, 200, { ok: true, chatId: id, chat: chatA });
      }

      if (pathname === '/api/messages' && req.method === 'GET') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        const chatId = url.searchParams.get('chatId');
        if (!chatId) return sendJSON(res, 400, { error: 'chatId required' });
        return sendJSON(res, 200, { ok: true, messages: messages[chatId] || [] });
      }

      if (pathname === '/api/messages' && req.method === 'POST') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        const body = await readBody(req);
        const chatId = body.chatId;
        if (!chatId) return sendJSON(res, 400, { error: 'chatId required' });
        const msg = {
          id: crypto.randomBytes(8).toString('hex'),
          from: user.username,
          text: body.text || '',
          sticker: body.sticker || null,
          time: Date.now()
        };
        if (!messages[chatId]) messages[chatId] = [];
        messages[chatId].push(msg);

        // update last msg for participants
        const preview = msg.sticker ? '🎭 Стикер' : (msg.text || '');
        for (const uname of Object.keys(chats)) {
          if (chats[uname][chatId]) {
            chats[uname][chatId].lastMsg = preview;
            chats[uname][chatId].lastTime = msg.time;
            if (uname !== user.username) {
              broadcast(uname, 'new_message', { chatId, message: msg });
              broadcast(uname, 'chat_updated', { chatId, lastMsg: preview, lastTime: msg.time });
            }
          }
        }
        persist();
        return sendJSON(res, 200, { ok: true, message: msg });
      }

      if (pathname === '/api/messages/delete' && req.method === 'POST') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        const body = await readBody(req);
        const list = messages[body.chatId] || [];
        const idx = list.findIndex(m => m.id === body.messageId && m.from === user.username);
        if (idx === -1) return sendJSON(res, 404, { error: 'Сообщение не найдено' });
        list.splice(idx, 1);
        persist();
        for (const uname of Object.keys(chats)) {
          if (chats[uname][body.chatId] && uname !== user.username) {
            broadcast(uname, 'message_deleted', { chatId: body.chatId, messageId: body.messageId });
          }
        }
        return sendJSON(res, 200, { ok: true });
      }

      // SSE stream
      if (pathname === '/api/events' && req.method === 'GET') {
        if (!user) return sendJSON(res, 401, { error: 'Не авторизован' });
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*'
        });
        res.write(`event: connected\ndata: {"ok":true}\n\n`);
        if (!sseClients.has(user.username)) sseClients.set(user.username, new Set());
        sseClients.get(user.username).add(res);
        req.on('close', () => {
          const set = sseClients.get(user.username);
          if (set) {
            set.delete(res);
            if (set.size === 0) sseClients.delete(user.username);
          }
        });
        return;
      }

      return sendJSON(res, 404, { error: 'Not found' });
    } catch (e) {
      console.error(e);
      return sendJSON(res, 500, { error: 'Server error' });
    }
  }

  // ---------- static ----------
  let filePath = path.join(ROOT, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403); return res.end('Forbidden');
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(ROOT, 'index.html');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404); return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': mime(filePath) });
    res.end(data);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚀 TALE (lite) запущен: http://localhost:${PORT}`);
  console.log(`📁 Данные: data/`);
  console.log(`📱 С телефона в Wi‑Fi: http://<IP-ПК>:${PORT}\n`);
});
