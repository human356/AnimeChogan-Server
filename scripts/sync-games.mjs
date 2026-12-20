import fs from 'node:fs';
const src = new URL('../../www/games.json', import.meta.url), dst = new URL('../games.json', import.meta.url);
try { fs.copyFileSync(src, dst); console.log('games.json synced'); } catch { /* فقط وقتی ../www هست */ }
