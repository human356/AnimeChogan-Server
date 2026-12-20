import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

let cache = { mtime: 0, map: new Map() };

function load() {
  const file = process.env.GAMES_FILE || path.join(config.staticDir, 'games.json');
  try {
    const st = fs.statSync(file);
    if (st.mtimeMs !== cache.mtime) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      const map = new Map();
      for (const g of data.games || []) map.set(g.id, g);
      cache = { mtime: st.mtimeMs, map };
    }
  } catch { /* فایل نبود: فهرست قبلی می‌ماند */ }
  return cache.map;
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
