// Импорт всей галереи телефона в локальную «Нашу ленту».
// Запуск: node tools/import-gallery.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'data');
const VIDEOS = path.join(DATA, 'videos');
const DB_FILE = path.join(DATA, 'db.json');
const ADB = 'C:/platform-tools/adb.exe';
const DEVICE = '1f5ecfd1';
const FFMPEG = 'C:/Users/Chuwi/AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-9.0.2-full_build/bin/ffmpeg.exe';
const TMP = path.join(ROOT, 'demo-import');
const ALREADY = new Set(['c7dd2f1769d5baa853d28d1797b47e37.mp4','d99be9c2198fb1d0f8687443366fd172.mp4','VID_20260330_051152_039.mp4','VID_20260430_144029_807.mp4','VID_20260430_144736_373.mp4','VID_20260430_145930_154.mp4','VID_20260428_095223_971.mp4','VID_20260422_051910_511.mp4','VID_20260422_051204_882.mp4','VID_20260430_144912_179.mp4']);
fs.mkdirSync(VIDEOS, { recursive: true }); fs.mkdirSync(TMP, { recursive: true });
let db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const owner = db.users.find(u => u.email === 'demo@nasha.local') || db.users[0];
if (!owner) { console.error('Нет пользователя-владельца в data/db.json'); process.exit(1); }
const list = execFileSync(ADB, ['-s', DEVICE, 'shell', 'content query --uri content://media/external/video/media --projection _display_name:_data:_size 2>/dev/null'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
const rows = [...list.matchAll(/Row: \d+ _display_name=(.+?), _data=(.+?), _size=(\d+)/g)].map(m => ({ name: m[1], src: m[2], size: Number(m[3]) })).filter(r => !ALREADY.has(r.name));
console.log('осталось импортировать:', rows.length);
let n = 0, skipped = 0;
const save = () => { const tmp = DB_FILE + '.import.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, DB_FILE); };
let next = db.videos.length + 1;
for (const r of rows) {
  const id = (++n).toString(16).padStart(12, '0') + Math.random().toString(16).slice(2, 4);
  const raw = path.join(TMP, 'raw.mp4');
  const out = path.join(VIDEOS, id + '.mp4');
  try {
    execFileSync(ADB, ['-s', DEVICE, 'pull', r.src, raw], { stdio: 'ignore', timeout: 180000 });
    execFileSync(FFMPEG, ['-y', '-i', raw, '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-sn', '-dn', '-vf', 'scale=480:854:force_original_aspect_ratio=decrease,pad=480:854:(ow-iw)/2:(oh-ih)/2:black,setsar=1', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', out], { stdio: 'ignore', timeout: 300000 });
    if (!fs.existsSync(out) || fs.statSync(out).size < 1000) throw new Error('ffmpeg output empty');
    db.videos.push({ id, title: 'Видео ' + String(next).padStart(3, '0'), desc: 'Из галереи телефона', authorId: owner.id, authorName: owner.name, likes: 0, created: Date.now() + next });
    next++; save();
    console.log('OK', n, '/', rows.length, r.name);
  } catch (e) {
    skipped++; try { fs.rmSync(out, { force: true }); } catch {}
    console.log('SKIP', r.name, String(e.message || e).slice(0, 80));
  } finally { try { fs.rmSync(raw, { force: true }); } catch {} }
}
console.log('ГОТОВО: добавлено', n - skipped, 'пропущено', skipped, 'всего видео в ленте', db.videos.length);
