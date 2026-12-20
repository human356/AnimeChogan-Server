import { WebSocketServer } from 'ws';
import { identify } from './auth.js';
import * as S from './service.js';
import { HttpError, allow, warn } from './util.js';

/* matchId -> Set<{ws, userId}> */
const rooms = new Map();
/* matchId -> { seq, events: [] }  ← حلقه‌ی کوچک برای تماشاگرانی که وسط بازی می‌رسند */
const relayLog = new Map();
const MAX_EVENTS = 200;
const MAX_BYTES = 4096;

const watchingCount = (matchId) => {
  const room = rooms.get(matchId);
  if (!room) return 0;
  let n = 0;
  for (const c of room) if (!c.userId || !S.isPlayer(matchId, c.userId)) n++;
  return n;
};
const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

export function viewFor(matchId, userId) {
  return S.matchView(matchId, userId, watchingCount(matchId));
}

/** رویداد بازی (حرکت، وضعیت صفحه، ...) را به بقیه می‌رساند. سرور فقط پخش می‌کند، قانون بازی را نمی‌داند. */
export function relay(matchId, userId, data) {
  const m = S.getMatch(matchId);
  if (!m) throw new HttpError(404, 'match-not-found');
  if (m.status !== 'active') throw new HttpError(409, 'match-not-active');
  if (!S.isPlayer(matchId, userId)) throw new HttpError(403, 'not-a-player');
  const raw = JSON.stringify(data ?? null);
  if (raw.length > MAX_BYTES) throw new HttpError(413, 'too-large');
  if (!allow('relay|' + matchId + '|' + userId, 30, 1000)) throw new HttpError(429, 'too-fast');
  let log = relayLog.get(matchId);
  if (!log) relayLog.set(matchId, (log = { seq: 0, events: [] }));
  const ev = { seq: ++log.seq, from: S.pid(userId), data, at: Date.now() };
  log.events.push(ev);
  if (log.events.length > MAX_EVENTS) log.events.shift();
  S.touchMatch(matchId);
  const room = rooms.get(matchId);
  if (room) for (const c of room) if (c.userId !== userId) send(c.ws, { t: 'relay', ...ev });
  return ev.seq;
}
export const relaySince = (matchId, since) => (relayLog.get(matchId)?.events || []).filter((e) => e.seq > since);

S.bus.on('match', (matchId) => {
  const room = rooms.get(matchId);
  if (room) for (const c of room) send(c.ws, { t: 'state', ...viewFor(matchId, c.userId) });
  const m = S.getMatch(matchId);
  if (m && m.status !== 'active') setTimeout(() => relayLog.delete(matchId), 10 * 60000).unref();
});

export function attachWebSocket(server, { originAllowed }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BYTES + 512 });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return socket.destroy();
    if (!originAllowed(req.headers.origin, req)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
    let who = null;
    try { who = identify({ initData: url.searchParams.get('init') || '', clientId: url.searchParams.get('cid') || '' }); }
    catch { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    const matchId = url.searchParams.get('match') || '';
    const m = S.getMatch(matchId);
    if (!m) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); return socket.destroy(); }
    let userId = who ? who.id : null;
    if (!userId) userId = S.verifyToken(matchId, url.searchParams.get('token') || '');
    wss.handleUpgrade(req, socket, head, (ws) => onConnect(ws, matchId, userId));
  });

  function onConnect(ws, matchId, userId) {
    const client = { ws, userId, alive: true };
    let room = rooms.get(matchId);
    if (!room) rooms.set(matchId, (room = new Set()));
    room.add(client);
    ws.on('pong', () => { client.alive = true; });
    send(ws, { t: 'state', ...viewFor(matchId, userId) });
    const log = relayLog.get(matchId);
    if (log) send(ws, { t: 'history', events: log.events });
    // تعداد تماشاگر برای همه تازه شود
    S.bus.emit('match', matchId);

    ws.on('message', (buf) => {
      let msg;
      try { msg = JSON.parse(buf.toString()); } catch { return; }
      try {
        if (msg.t === 'ping') return send(ws, { t: 'pong' });
        if (!userId) throw new HttpError(403, 'not-a-player');
        if (msg.t === 'score') S.addScore(matchId, userId);
        else if (msg.t === 'win') S.claimWin(matchId, userId);
        else if (msg.t === 'leave') S.leaveMatch(matchId, userId);
        else if (msg.t === 'relay') relay(matchId, userId, msg.data);
      } catch (e) {
        if (e instanceof HttpError) send(ws, { t: 'error', code: e.code });
        else warn('ws handler', e);
      }
    });
    ws.on('close', () => {
      room.delete(client);
      if (!room.size) rooms.delete(matchId); else S.bus.emit('match', matchId);
    });
    ws.on('error', () => {});
  }

  const beat = setInterval(() => {
    for (const room of rooms.values()) for (const c of room) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false; c.ws.ping();
    }
  }, 30000);
  beat.unref();
  return wss;
}
