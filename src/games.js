import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { warn } from './util.js';

let cache = { file: '', mtime: 0, map: new Map() };
let remote = null;   // فهرستی که از آدرس فرانت گرفته شد (اولویت اول)

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const toMap = (data) => { const m = new Map(); for (const g of (data && data.games) || []) m.set(g.id, g); return m; };

/** فرانت و سرور روی دو سرویس جدا (مثلاً Railway) هستند؛ پس ../www کنار سرور وجود ندارد.
 *  ترتیب منبع‌ها: GAMES_URL (یا CORS_ORIGINS + /games.json) ← GAMES_FILE ← <STATIC_DIR>/games.json ← server/games.json (کپی همراه سرور) */
function candidates() {
  return [process.env.GAMES_FILE, path.join(config.staticDir, 'games.json'), here('../games.json')].filter(Boolean);
}
function load() {
  if (remote && remote.size) return remote;
  for (const file of candidates()) {
    try {
      const st = fs.statSync(file);
      if (cache.file !== file || st.mtimeMs !== cache.mtime) cache = { file, mtime: st.mtimeMs, map: toMap(JSON.parse(fs.readFileSync(file, 'utf8'))) };
      if (cache.map.size) return cache.map;
    } catch { /* منبع بعدی */ }
  }
  return cache.map;
}

export function gamesUrl() {
  if (process.env.GAMES_URL) return process.env.GAMES_URL;
  const o = config.corsOrigins.find((c) => /^https?:\/\//.test(c));
  return o ? o.replace(/\/+$/, '') + '/games.json' : '';
}
/** فهرست بازی‌ها را از فرانتِ زنده می‌گیرد تا همیشه با چیزی که کاربر در منو می‌بیند یکی باشد */
export async function refreshGames() {
  const url = gamesUrl();
  if (!url) return load().size;
  try {
    const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error('http ' + res.status);
    const m = toMap(await res.json());
    if (m.size) remote = m;
  } catch (e) { warn('games.json از ' + url + ' گرفته نشد، از کپی محلی استفاده می‌شود:', e.message); }
  return load().size;
}

/** بازی‌ی چندنفره‌ی معتبر یا null. people = بیشینه‌ی بازیکن‌ها در games.json */
export function getGame(id) {
  const g = load().get(String(id));
  if (!g || !(g.people >= 2)) return null;
  return g;
}
export function gameName(id, lang = 'fa') {
  const g = load().get(String(id));
  if (!g) return String(id);
  const n = g.name;
  return (n && typeof n === 'object') ? (n[lang] || n.en || g.id) : (n || g.id);
}
