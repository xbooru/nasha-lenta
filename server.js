// Наша лента — минимальный сервер соцсети: email+пароль, видео, лента, лайки.
// Node 20+, без зависимостей. Данные: data/db.json, видео: data/videos/.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'videos');
const DB_FILE = path.join(DATA, 'db.json');
const PORT = Number(process.env.PORT || 3000);
const MAX_VIDEO = 200 * 1024 * 1024;
fs.mkdirSync(UPLOADS, { recursive: true });
let db = { users: [], sessions: {}, videos: [], likes: {}, comments: {} };
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch {}
function save() { const tmp = DB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, DB_FILE); }
const uid = () => crypto.randomBytes(9).toString('hex');
const hash = (password, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(password, salt, 32).toString('hex');
const check = (password, stored) => { const [salt] = String(stored).split(':'); return crypto.timingSafeEqual(Buffer.from(hash(password, salt)), Buffer.from(stored)); };
function user(req) { const m = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie || ''); const id = m && db.sessions[m[1]]; return id ? db.users.find(u => u.id === id) : null; }
function send(res, status, obj, headers = {}) { const body = JSON.stringify(obj); res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(body); }
function cookie(token) { return 'sid=' + token + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000'; }
function read(req, limit) { return new Promise((resolve, reject) => { const chunks = []; let size = 0; req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); }); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); }); }
async function jsonBody(req, res, limit = 1024 * 1024) { try { return JSON.parse((await read(req, limit)).toString('utf8') || '{}'); } catch { send(res, 400, { error: 'Некорректный запрос' }); return null; } }
const publicUser = u => ({ id: u.id, email: u.email, name: u.name, rating: u.rating || 0 });
const publicVideo = (v, me) => ({ id: v.id, title: v.title, desc: v.desc, author: v.authorName, authorId: v.authorId, url: '/media/' + v.id, likes: v.likes, liked: Boolean(me && (db.likes[v.id] || []).includes(me.id)), comments: (db.comments[v.id] || []).length, created: v.created });
function login(res, u) { const token = crypto.randomBytes(24).toString('hex'); db.sessions[token] = u.id; save(); send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': cookie(token) }); }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm' };
function staticFile(req, res, rel, forceType) {
  const file = path.resolve(ROOT, rel.replace(/^\/+/, ''));
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    let start = 0, end = st.size - 1; const range = req.headers.range;
    if (range) { const m = /bytes=(\d*)-(\d*)/.exec(range); if (m) { start = m[1] ? Number(m[1]) : 0; end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1; if (start > end) { res.writeHead(416); return res.end(); } } }
    const headers = { 'Content-Type': forceType || MIME[path.extname(file)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
    if (range) { headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`; headers['Content-Length'] = end - start + 1; res.writeHead(206, headers); } else { headers['Content-Length'] = st.size; res.writeHead(200, headers); }
    fs.createReadStream(file, { start, end }).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/health') return send(res, 200, { ok: true });
    if (p === '/api/register' && req.method === 'POST') {
      const b = await jsonBody(req, res); if (!b) return;
      const email = String(b.email || '').trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) return send(res, 400, { error: 'Нужна почта' });
      if (String(b.password || '').length < 6) return send(res, 400, { error: 'Пароль — от 6 символов' });
      if (db.users.some(u => u.email === email)) return send(res, 409, { error: 'Такая почта уже зарегистрирована' });
      const u = { id: uid(), email, name: String(b.name || email.split('@')[0]).slice(0, 40), pass: hash(String(b.password)), rating: 0 }; db.users.push(u); return login(res, u);
    }
    if (p === '/api/login' && req.method === 'POST') {
      const b = await jsonBody(req, res); if (!b) return;
      const u = db.users.find(x => x.email === String(b.email || '').trim().toLowerCase());
      if (!u || !check(String(b.password || ''), u.pass)) return send(res, 401, { error: 'Неверная почта или пароль' });
      return login(res, u);
    }
    if (p === '/api/logout' && req.method === 'POST') { const m = /(?:^|; )sid=([^;]+)/.exec(req.headers.cookie || ''); if (m) delete db.sessions[m[1]]; save(); return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; Path=/; Max-Age=0' }); }
    if (p === '/api/me') { const u = user(req); return u ? send(res, 200, { user: publicUser(u) }) : send(res, 401, { error: 'Нужен вход' }); }
    if (p === '/api/feed' && req.method === 'GET') { const me = user(req); return send(res, 200, { videos: db.videos.slice().sort((a, b) => b.created - a.created).map(v => publicVideo(v, me)) }); }
    if (p === '/api/videos' && req.method === 'POST') {
      const me = user(req); if (!me) return send(res, 401, { error: 'Нужен вход' });
      if (!/^video\//.test(req.headers['content-type'] || '')) return send(res, 400, { error: 'Нужен видеофайл' });
      const buf = await read(req, MAX_VIDEO); if (!buf.length) return send(res, 400, { error: 'Пустой файл' });
      const id = uid(); const raw = path.join(UPLOADS, id + '.raw'); const finalPath = path.join(UPLOADS, id + '.mp4');
      fs.writeFileSync(raw, buf);
      const ok = await new Promise(resolve => {
        const ff = spawn(process.env.FFMPEG_PATH || 'ffmpeg', ['-y', '-i', raw, '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-sn', '-dn', '-vf', 'scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:black,setsar=1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', finalPath], { stdio: 'ignore' });
        ff.on('error', () => resolve(false)); ff.on('close', code => resolve(code === 0 && fs.existsSync(finalPath)));
      });
      fs.unlinkSync(raw);
      if (!ok) { try { fs.unlinkSync(finalPath); } catch {} return send(res, 415, { error: 'Не удалось перекодировать видео' }); }
      let title = 'Видео', desc = '';
      try { title = decodeURIComponent(String(req.headers['x-title'] || 'Видео')); } catch {}
      try { desc = decodeURIComponent(String(req.headers['x-desc'] || '')); } catch {}
      const v = { id, title: title.slice(0, 80), desc: desc.slice(0, 300), authorId: me.id, authorName: me.name, likes: 0, created: Date.now() };
      db.videos.push(v); save(); return send(res, 201, { video: publicVideo(v, me) });
    }
    let m = /^\/api\/videos\/([^/]+)\/like$/.exec(p);
    if (m && req.method === 'POST') { const me = user(req); if (!me) return send(res, 401, { error: 'Нужен вход' }); const v = db.videos.find(x => x.id === m[1]); if (!v) return send(res, 404, { error: 'Нет видео' }); const arr = db.likes[v.id] = db.likes[v.id] || []; const i = arr.indexOf(me.id); if (i >= 0) { arr.splice(i, 1); v.likes = Math.max(0, v.likes - 1); } else { arr.push(me.id); v.likes++; } save(); return send(res, 200, { video: publicVideo(v, me) }); }
    m = /^\/api\/videos\/([^/]+)\/comments$/.exec(p);
    if (m && req.method === 'GET') { const list = (db.comments[m[1]] || []).map(c => ({ id: c.id, text: c.text, author: c.authorName, created: c.created })); return send(res, 200, { comments: list }); }
    if (m && req.method === 'POST') { const me = user(req); if (!me) return send(res, 401, { error: 'Нужен вход' }); const b = await jsonBody(req, res); if (!b) return; const text = String(b.text || '').trim(); if (!text) return send(res, 400, { error: 'Пустой комментарий' }); const v = db.videos.find(x => x.id === m[1]); if (!v) return send(res, 404, { error: 'Нет видео' }); const c = { id: uid(), text: text.slice(0, 500), authorId: me.id, authorName: me.name, created: Date.now() }; (db.comments[v.id] = db.comments[v.id] || []).push(c); save(); return send(res, 201, { comments: db.comments[v.id].map(x => ({ id: x.id, text: x.text, author: x.authorName, created: x.created })) }); }
    m = /^\/media\/([a-f0-9]+)$/.exec(p);
    if (m && req.method === 'GET') { if (!db.videos.some(v => v.id === m[1])) { res.writeHead(404); return res.end(); } const file = fs.existsSync(path.join(UPLOADS, m[1] + '.mp4')) ? 'data/videos/' + m[1] + '.mp4' : 'data/videos/' + m[1]; return staticFile(req, res, file, 'video/mp4'); }
    if (req.method === 'GET' || req.method === 'HEAD') {
      let rel = null;
      if (p === '/') rel = 'social.html';
      else if (['/index.html', '/social.html', '/manifest.webmanifest', '/sw.js', '/favicon.ico'].includes(p)) rel = p.slice(1);
      else if (/^\/icons\/[A-Za-z0-9._-]+$/.test(p)) rel = p.slice(1);
      if (rel) return staticFile(req, res, rel);
      res.writeHead(404); return res.end('Not found');
    }
    send(res, 404, { error: 'Не найдено' });
  } catch (e) { send(res, e.message === 'too large' ? 413 : 500, { error: e.message === 'too large' ? 'Файл больше 200 МБ' : 'Ошибка сервера' }); }
});
server.listen(PORT, () => console.log('Наша лента: http://localhost:' + PORT + ' (email+пароль, данные в data/)'));
