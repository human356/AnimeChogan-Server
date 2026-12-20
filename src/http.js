import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { identify } from './auth.js';
import { HttpError, allow, cleanName, warn } from './util.js';
import * as S from './service.js';
import * as bot from './bot.js';
import { relay, relaySince, viewFor, attachWebSocket } from './realtime.js';
import { tgEnabled, isMember } from './tg.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon'
};

const normOrigin = (s) => String(s || '').trim().replace(/\/+$/, '').toLowerCase();
const originAllowed = (origin, req) => {
  if (!origin || !config.corsOrigins.length) return true;   // بدون محدودیت
  if (config.corsOrigins.includes('*')) return true;
  const o = normOrigin(origin);
  if (config.corsOrigins.some((c) => normOrigin(c) === o)) return true;
  // هم‌مبدأ: وقتی فرانت را خودِ همین سرور سرو می‌کند، مرورگر برای POST و WebSocket هم Origin می‌فرستد
  if (req) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    try { if (host && new URL(origin).host.toLowerCase() === host) return true; } catch { /* origin نامعتبر */ }
  }
  return false;
};

/** آدرس‌های داخلی/خصوصی: پراکسی‌ی پلتفرم (Railway، Render، ...) از این رده‌ها وصل می‌شود */
function isPrivateIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/i, '').toLowerCase();
  if (ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80')) return true;
  const m = /^(\d+)\.(\d+)\./.exec(ip);
  if (!m) return false;
  const a = +m[1], b = +m[2];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}
function clientIp(req) {
  const peer = req.socket.remoteAddress || '';
  // اگر TRUST_PROXY=1 باشد یا اتصال از پراکسی داخلی بیاید، IP واقعی کاربر از X-Forwarded-For خوانده می‌شود.
  // (قبلاً همه‌ی کاربران یک IP پراکسی می‌شدند و سقف ۳۰۰ درخواست/دقیقه بین همه مشترک بود → 429)
  if (config.trustProxy || isPrivateIp(peer)) {
    const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (f) return f;
  }
  return peer;
}

async function readJson(req) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 16384) throw new HttpError(413, 'too-large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) || {}; } catch { throw new HttpError(400, 'bad-json'); }
}

function who(req, url, { required = true, hint } = {}) {
  const w = identify({
    initData: req.headers['x-telegram-init-data'] || '',
    clientId: req.headers['x-client-id'] || ''
  });
  if (!w) { if (required) throw new HttpError(401, 'unauthorized'); return null; }
  return { who: w, user: S.upsertUser(w, hint) };
}
const tgOnly = (a) => { if (a.who.kind !== 'tg') throw new HttpError(403, 'telegram-required'); return a; };

/** هویت برای مبارزه: ابتدا احراز هویت، وگرنه توکن مبارزه، وگرنه تماشاگر ناشناس */
function matchViewer(req, url, matchId) {
  const a = who(req, url, { required: false });
  if (a) return a.user.id;
  return S.verifyToken(matchId, url.searchParams.get('token') || '') || null;
}

/* ------------------------------------------------------------------ مسیرها */
const routes = [];
const route = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

route('GET', '/api/health', () => ({ ok: true, telegram: tgEnabled() }));

route('POST', '/api/profile', async ({ req, url, body }) => {
  const a = who(req, url, { hint: { name: body.name } });
  const u = S.setProfile(a.user.id, { name: body.name, photo: body.photo });
  return { profile: S.profileView(u) };
});
route('GET', '/api/me', ({ req, url }) => ({ profile: S.profileView(who(req, url).user) }));
route('GET', '/api/leaderboard', ({ url }) => ({ players: S.leaderboard(parseInt(url.searchParams.get('limit') || '20', 10)) }));

/* --- مچ‌میکینگ خودکار */
route('POST', '/api/auto/join', ({ req, url, body }) => {
  const a = who(req, url, { hint: { name: body.name } });
  return S.joinQueue(a.user, { gameId: String(body.gameId || ''), count: body.count, character: body.character });
});
route('GET', '/api/auto/status', ({ req, url }) => S.queueStatus(url.searchParams.get('queueId') || '', who(req, url).user));
route('POST', '/api/auto/leave', ({ req, url }) => { S.leaveQueue(who(req, url).user); return { ok: true }; });

/* --- گروه‌های تلگرام */
route('GET', '/api/groups', ({ req, url }) => ({ groups: S.listGroups(tgOnly(who(req, url)).user.id) }));
route('POST', '/api/groups/remove', ({ req, url, body }) => {
  const a = tgOnly(who(req, url));
  S.removeGroup(a.user.id, String(body.groupId || ''));
  return { ok: true };
});

/* --- دعوت گروهی */
route('POST', '/api/invite', async ({ req, url, body }) => {
  const a = tgOnly(who(req, url));
  const inv = await bot.createInviteFlow(a.user, a.who.tg.id, {
    groupId: body.groupId, gameId: String(body.gameId || ''), count: body.count, settings: body.settings
  });
  return { inviteId: inv.id, token: S.signToken('invite:' + inv.id, a.user.id), invite: S.inviteView(inv), youAccepted: true };
});
function inviteOut(inv, userId) {
  const v = S.inviteView(inv);
  const you = !!userId && S.inviteAccepted(inv.id).some((p) => p.user_id === userId);
  return { invite: v, youAccepted: you, token: inv.match_id && you ? S.signToken(inv.match_id, userId) : '' };
}
route('GET', '/api/invite/:id', ({ req, url, params }) => {
  const inv = S.getInvite(params.id);
  if (!inv) throw new HttpError(404, 'invite-not-found');
  const a = who(req, url, { required: false });
  const userId = a ? a.user.id : S.verifyToken('invite:' + inv.id, url.searchParams.get('token') || '');
  return inviteOut(inv, userId);
});
route('POST', '/api/invite/:id/respond', async ({ req, url, body, params }) => {
  const a = tgOnly(who(req, url));
  const inv = S.getInvite(params.id);
  if (!inv) throw new HttpError(404, 'invite-not-found');
  if (inv.creator_id !== a.user.id && body.accept && !(await isMember(inv.chat_id, a.who.tg.id))) {
    throw new HttpError(403, 'not-a-member');
  }
  const r = S.respondInvite(params.id, a.user, !!body.accept);
  return { status: r.status, invite: r.invite, youAccepted: r.youAccepted, matchId: r.matchId,
           token: r.matchId && r.youAccepted ? S.signToken(r.matchId, a.user.id) : '' };
});

/* --- مبارزه */
route('GET', '/api/match/:id', ({ req, url, params }) => {
  const v = viewFor(params.id, matchViewer(req, url, params.id));
  if (!v) throw new HttpError(404, 'match-not-found');
  return v;
});
const needPlayer = (req, url, id) => {
  const uid = matchViewer(req, url, id);
  if (!uid) throw new HttpError(401, 'unauthorized');
  return uid;
};
route('POST', '/api/match/:id/score', ({ req, url, params, body }) => {
  const uid = needPlayer(req, url, params.id);
  S.addScore(params.id, uid);   // مقدار delta از کلاینت نادیده گرفته می‌شود؛ فقط +۱
  return viewFor(params.id, uid);
});
route('POST', '/api/match/:id/win', ({ req, url, params }) => {
  const uid = needPlayer(req, url, params.id);
  S.claimWin(params.id, uid);   // winnerId کلاینت نادیده گرفته می‌شود؛ سرور از امتیاز خودش تصمیم می‌گیرد
  return viewFor(params.id, uid);
});
route('POST', '/api/match/:id/leave', ({ req, url, params }) => {
  const uid = needPlayer(req, url, params.id);
  S.leaveMatch(params.id, uid);
  return viewFor(params.id, uid);
});
route('POST', '/api/match/:id/relay', ({ req, url, params, body }) => {
  const uid = needPlayer(req, url, params.id);
  return { seq: relay(params.id, uid, body.data) };
});
route('GET', '/api/match/:id/relay', ({ url, params }) => ({ events: relaySince(params.id, parseInt(url.searchParams.get('since') || '0', 10)) }));

/* --- وب‌هوک تلگرام */
route('POST', '/api/telegram/webhook', async ({ req, body }) => {
  if (config.webhookSecret && req.headers['x-telegram-bot-api-secret-token'] !== config.webhookSecret) throw new HttpError(403, 'forbidden');
  bot.handleUpdate(body).catch((e) => warn('webhook update', e));
  return { ok: true };
});

/* ------------------------------------------------------------ فایل‌های ثابت */
function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end(); }
  if (rel.includes('\0')) { res.writeHead(400); return res.end(); }
  let file = path.join(config.staticDir, rel);
  if (!file.startsWith(path.resolve(config.staticDir))) { res.writeHead(403); return res.end(); }
  try {
    let st = fs.statSync(file);
    if (st.isDirectory()) { file = path.join(file, 'index.html'); st = fs.statSync(file); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const cache = /sw\.js$|version\.js$|\.html$|games\.json$/.test(file) ? 'no-cache' : 'public, max-age=3600';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': cache });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); }
}

/* ---------------------------------------------------------------- سرور */
export function createServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const origin = req.headers.origin;
    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, url.pathname);
    }
    const cors = {};
    if (origin && originAllowed(origin, req)) {
      cors['Access-Control-Allow-Origin'] = origin;
      cors['Vary'] = 'Origin';
      cors['Access-Control-Allow-Headers'] = 'Content-Type, X-Telegram-Init-Data, X-Client-Id';
      cors['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    }
    const out = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors });
      res.end(JSON.stringify(data));
    };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (origin && !originAllowed(origin, req)) return out(403, { error: 'origin-not-allowed' });
    try {
      if (!allow('ip|' + clientIp(req), 300, 60000)) throw new HttpError(429, 'rate-limited');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const body = req.method === 'POST' ? await readJson(req) : {};
        const data = await r.fn({ req, url, body, params: m.groups || {} });
        return out(200, data);
      }
      throw new HttpError(404, 'not-found');
    } catch (e) {
      if (e instanceof HttpError) return out(e.status, { error: e.code });
      warn('unhandled', req.method, url.pathname, e);
      return out(500, { error: 'server-error' });
    }
  });
  attachWebSocket(server, { originAllowed });
  return server;
}
