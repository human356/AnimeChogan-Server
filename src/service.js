import { createHmac, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { db, tx } from './db.js';
import { config } from './config.js';
import { HttpError, cleanName, rid, now } from './util.js';
import { getGame } from './games.js';

/** رویدادها: 'match' (matchId)، 'invite' (inviteId) */
export const bus = new EventEmitter();
bus.setMaxListeners(0);

const TARGETS = [3, 5, 10, 15];

/* ----------------------------------------------------------- شناسه و توکن */
export const pid = (userId) => 'p_' + createHmac('sha256', config.secret).update('pid|' + userId).digest('hex').slice(0, 12);

export function signToken(scope, userId) {
  const sig = createHmac('sha256', config.secret).update(scope + '|' + userId).digest('base64url').slice(0, 32);
  return Buffer.from(userId).toString('base64url') + '.' + sig;
}
export function verifyToken(scope, token) {
  if (typeof token !== 'string' || token.length > 200) return null;
  const [u, sig] = token.split('.');
  if (!u || !sig) return null;
  let userId;
  try { userId = Buffer.from(u, 'base64url').toString('utf8'); } catch { return null; }
  const want = createHmac('sha256', config.secret).update(scope + '|' + userId).digest('base64url').slice(0, 32);
  const a = Buffer.from(sig), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b) ? userId : null;
}

/* ----------------------------------------------------------------- کاربر */
export function getUser(id) { return db.prepare('SELECT * FROM users WHERE id=?').get(id) || null; }

/**
 * ساخت/به‌روزرسانی حساب. اسم و عکس تلگرام هنگام ساخت حساب برداشته می‌شود.
 * اگر کاربر اسم را دستی گذاشته باشد (name_manual) دیگر از تلگرام بازنویسی نمی‌شود.
 * مهمان‌ها (بدون تلگرام) اسم را از hint.name می‌گیرند.
 */
export function upsertUser(who, hint = {}) {
  const t = now();
  const tgName = who.tg ? cleanName([who.tg.first_name, who.tg.last_name].filter(Boolean).join(' ')) : '';
  const tgPhoto = who.tg && typeof who.tg.photo_url === 'string' && /^https:\/\//.test(who.tg.photo_url) ? who.tg.photo_url.slice(0, 400) : '';
  const hinted = cleanName(hint.name);
  let u = getUser(who.id);
  if (!u) {
    const name = tgName || hinted || ('Player' + Math.floor(1000 + Math.random() * 9000));
    db.prepare('INSERT INTO users (id,name,photo,created_at,updated_at) VALUES (?,?,?,?,?)').run(who.id, name, tgPhoto, t, t);
    return getUser(who.id);
  }
  const nn = tgName || hinted;
  if (!u.name_manual && nn && nn !== u.name) db.prepare('UPDATE users SET name=?, updated_at=? WHERE id=?').run(nn, t, u.id);
  if (!u.photo_manual && tgPhoto && tgPhoto !== u.photo) db.prepare('UPDATE users SET photo=?, updated_at=? WHERE id=?').run(tgPhoto, t, u.id);
  return getUser(who.id);
}

/** ویرایش دستی پروفایل (برای کسی که تلگرام ندارد، یا می‌خواهد اسم را عوض کند) */
export function setProfile(userId, { name, photo }) {
  const n = cleanName(name);
  if (name !== undefined && !n) throw new HttpError(400, 'bad-name');
  if (n) db.prepare('UPDATE users SET name=?, name_manual=1, updated_at=? WHERE id=?').run(n, now(), userId);
  if (typeof photo === 'string') {
    if (photo === '' || /^https:\/\/[^\s]{1,380}$/.test(photo)) {
      db.prepare('UPDATE users SET photo=?, photo_manual=1, updated_at=? WHERE id=?').run(photo, now(), userId);
    } else throw new HttpError(400, 'bad-photo');
  }
  return getUser(userId);
}
export function profileView(u) {
  return { id: pid(u.id), name: u.name, photo: u.photo, points: u.points, wins: u.wins, played: u.played, telegram: u.id.startsWith('tg:') };
}
export function leaderboard(limit = 20) {
  return db.prepare('SELECT * FROM users WHERE points>0 ORDER BY points DESC, wins DESC LIMIT ?').all(Math.min(50, Math.max(1, limit)))
    .map((u, i) => ({ rank: i + 1, id: pid(u.id), name: u.name, photo: u.photo, points: u.points, wins: u.wins }));
}

/* ----------------------------------------------------------------- گروه‌ها */
export function addGroup(userId, chatId, title) {
  db.prepare(`INSERT INTO user_groups (user_id,chat_id,title,added_at) VALUES (?,?,?,?)
    ON CONFLICT(user_id,chat_id) DO UPDATE SET title=excluded.title`).run(userId, String(chatId), String(title || '').slice(0, 128), now());
}
export const listGroups = (userId) => db.prepare('SELECT chat_id AS id, title FROM user_groups WHERE user_id=? ORDER BY added_at DESC').all(userId);
export const hasGroup = (userId, chatId) => !!db.prepare('SELECT 1 FROM user_groups WHERE user_id=? AND chat_id=?').get(userId, String(chatId));
export const removeGroup = (userId, chatId) => db.prepare('DELETE FROM user_groups WHERE user_id=? AND chat_id=?').run(userId, String(chatId)).changes > 0;
export function dropChat(chatId) { db.prepare('DELETE FROM user_groups WHERE chat_id=?').run(String(chatId)); }
export function migrateChat(oldId, newId) {
  db.prepare('UPDATE user_groups SET chat_id=? WHERE chat_id=?').run(String(newId), String(oldId));
  db.prepare('UPDATE invites SET chat_id=? WHERE chat_id=?').run(String(newId), String(oldId));
}

/* ---------------------------------------------------------------- دعوت‌ها */
const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };

export function getInvite(id) { return db.prepare('SELECT * FROM invites WHERE id=?').get(String(id)) || null; }
export function inviteAccepted(id) {
  return db.prepare(`SELECT u.id AS user_id, u.name, u.photo FROM invite_players ip JOIN users u ON u.id=ip.user_id
    WHERE ip.invite_id=? ORDER BY ip.joined_at, ip.rowid`).all(id);
}
export function inviteView(inv) {
  const creator = getUser(inv.creator_id);
  return {
    id: inv.id, gameId: inv.game_id, count: inv.count, settings: parse(inv.settings), status: inv.status,
    matchId: inv.match_id || '', expiresAt: inv.expires_at,
    creator: { id: pid(inv.creator_id), name: creator ? creator.name : '' },
    accepted: inviteAccepted(inv.id).map((p) => ({ id: pid(p.user_id), name: p.name, photo: p.photo }))
  };
}

/** ساخت ردیف دعوت (ارسال پیام تلگرام در bot.js انجام می‌شود). */
export function createInviteRow(user, { groupId, gameId, count, settings }) {
  const game = getGame(gameId);
  if (!game) throw new HttpError(400, 'bad-game');
  count = parseInt(count, 10);
  if (!(count >= 2 && count <= Math.min(4, game.people))) throw new HttpError(400, 'bad-count');
  if (!hasGroup(user.id, groupId)) throw new HttpError(403, 'group-not-yours');
  let target = parseInt(settings && settings.target, 10);
  if (!TARGETS.includes(target)) target = 5;
  const id = rid(8);
  const t = now();
  const replaced = [];
  tx(() => {
    // هر کاربر در هر گروه فقط یک دعوت باز دارد؛ دعوت قبلی لغو می‌شود
    for (const old of db.prepare("SELECT id FROM invites WHERE creator_id=? AND chat_id=? AND status='open'").all(user.id, String(groupId))) {
      db.prepare("UPDATE invites SET status='cancelled' WHERE id=?").run(old.id);
      replaced.push(old.id);
    }
    db.prepare(`INSERT INTO invites (id,chat_id,creator_id,game_id,count,settings,status,created_at,expires_at)
      VALUES (?,?,?,?,?,?,'open',?,?)`).run(id, String(groupId), user.id, gameId, count, JSON.stringify({ target }), t, t + config.inviteTtlMs);
    db.prepare('INSERT INTO invite_players (invite_id,user_id,joined_at) VALUES (?,?,?)').run(id, user.id, t);
  });
  replaced.forEach((r) => bus.emit('invite', r));
  return getInvite(id);
}
export function discardInvite(id) {
  db.prepare('DELETE FROM invite_players WHERE invite_id=?').run(id);
  db.prepare('DELETE FROM invites WHERE id=?').run(id);
}
export function markResultSent(id) { db.prepare('UPDATE invites SET result_sent=1 WHERE id=?').run(id); }
export function setInviteMessage(id, messageId) { db.prepare('UPDATE invites SET message_id=? WHERE id=?').run(messageId, id); }

export function expireDueInvites() {
  const due = db.prepare("SELECT id FROM invites WHERE status='open' AND expires_at<=?").all(now());
  for (const d of due) {
    db.prepare("UPDATE invites SET status='expired' WHERE id=? AND status='open'").run(d.id);
    bus.emit('invite', d.id);
  }
}

/**
 * قبول یا انصراف. نتیجه: { status, invite, youAccepted, matchId?, changed }
 * سازنده‌ی دعوت اگر انصراف دهد کل دعوت لغو می‌شود.
 */
export function respondInvite(inviteId, user, accept) {
  const res = tx(() => {
    let inv = getInvite(inviteId);
    if (!inv) throw new HttpError(404, 'invite-not-found');
    if (inv.status === 'open' && inv.expires_at <= now()) {
      db.prepare("UPDATE invites SET status='expired' WHERE id=?").run(inv.id);
      inv = getInvite(inv.id);
    }
    const already = !!db.prepare('SELECT 1 FROM invite_players WHERE invite_id=? AND user_id=?').get(inv.id, user.id);
    if (inv.status !== 'open') return { inv, changed: inv.status === 'expired', reason: inv.status, already };
    let changed = false;
    if (accept && !already) {
      db.prepare('INSERT INTO invite_players (invite_id,user_id,joined_at) VALUES (?,?,?)').run(inv.id, user.id, now());
      changed = true;
    } else if (!accept && already) {
      if (inv.creator_id === user.id) db.prepare("UPDATE invites SET status='cancelled' WHERE id=?").run(inv.id);
      else db.prepare('DELETE FROM invite_players WHERE invite_id=? AND user_id=?').run(inv.id, user.id);
      changed = true;
    }
    inv = getInvite(inv.id);
    if (inv.status === 'open') {
      const n = db.prepare('SELECT COUNT(*) AS n FROM invite_players WHERE invite_id=?').get(inv.id).n;
      if (n >= inv.count) {
        const players = inviteAccepted(inv.id).slice(0, inv.count);
        const matchId = createMatchRow({
          gameId: inv.game_id, count: inv.count, settings: parse(inv.settings), source: 'group',
          inviteId: inv.id, chatId: inv.chat_id, players: players.map((p) => ({ userId: p.user_id }))
        });
        db.prepare("UPDATE invites SET status='filled', match_id=? WHERE id=?").run(matchId, inv.id);
        inv = getInvite(inv.id);
        changed = true;
      }
    }
    return { inv, changed };
  });
  const inv = res.inv;
  const youAccepted = !!db.prepare('SELECT 1 FROM invite_players WHERE invite_id=? AND user_id=?').get(inv.id, user.id);
  if (res.changed) bus.emit('invite', inv.id);
  return { status: inv.status, invite: inviteView(inv), youAccepted, matchId: inv.match_id || '', changed: res.changed };
}

/* ------------------------------------------------------------------ مبارزه */
export function createMatchRow({ gameId, count, settings, source, inviteId = null, chatId = null, players }) {
  const id = 'match_' + rid(9);
  const t = now();
  db.prepare(`INSERT INTO matches (id,game_id,count,settings,status,source,invite_id,chat_id,created_at,last_activity)
    VALUES (?,?,?,?, 'active', ?,?,?,?,?)`).run(id, gameId, count, JSON.stringify(settings || {}), source, inviteId, chatId, t, t);
  players.forEach((p, i) => {
    const u = getUser(p.userId);
    db.prepare('INSERT INTO match_players (match_id,user_id,seat,name,character) VALUES (?,?,?,?,?)')
      .run(id, p.userId, i, (u && u.name) || p.name || '', String(p.character || '').slice(0, 40));
  });
  return id;
}
export const getMatch = (id) => db.prepare('SELECT * FROM matches WHERE id=?').get(String(id)) || null;
const matchPlayers = (id) => db.prepare(`SELECT mp.*, u.photo FROM match_players mp LEFT JOIN users u ON u.id=mp.user_id
  WHERE mp.match_id=? ORDER BY mp.seat`).all(id);

export function matchView(matchId, viewerId, watching = 0) {
  const m = getMatch(matchId);
  if (!m) return null;
  const players = matchPlayers(m.id);
  const me = viewerId ? players.find((p) => p.user_id === viewerId) : null;
  return {
    match: {
      id: m.id, gameId: m.game_id, count: m.count, settings: parse(m.settings), status: m.status, source: m.source,
      winner: m.winner_id ? pid(m.winner_id) : '', pointsAwarded: m.points_awarded,
      createdAt: m.created_at, finishedAt: m.finished_at || 0,
      players: players.map((p) => ({ id: pid(p.user_id), name: p.name, photo: p.photo || '', character: p.character, score: p.score, left: !!p.left }))
    },
    role: me ? 'player' : 'spectator',
    you: me ? { id: pid(me.user_id), token: signToken(m.id, me.user_id), score: me.score }
            : { id: viewerId ? pid(viewerId) : '', token: '', score: 0 },
    watching
  };
}
export function isPlayer(matchId, userId) {
  return !!db.prepare('SELECT 1 FROM match_players WHERE match_id=? AND user_id=? AND left=0').get(matchId, userId);
}

const lastScoreAt = new Map();
/** امتیاز را سرور می‌شمارد؛ فقط +۱ و حداکثر هر ۴۰۰ میلی‌ثانیه برای هر بازیکن */
export function addScore(matchId, userId) {
  const m = getMatch(matchId);
  if (!m) throw new HttpError(404, 'match-not-found');
  if (m.status !== 'active') throw new HttpError(409, 'match-not-active');
  if (!isPlayer(matchId, userId)) throw new HttpError(403, 'not-a-player');
  const key = matchId + '|' + userId;
  const t = now();
  if (t - (lastScoreAt.get(key) || 0) < 400) throw new HttpError(429, 'too-fast');
  lastScoreAt.set(key, t);
  db.prepare('UPDATE match_players SET score=score+1 WHERE match_id=? AND user_id=?').run(matchId, userId);
  db.prepare('UPDATE matches SET last_activity=? WHERE id=?').run(t, matchId);
  const target = parse(m.settings).target || 5;
  const row = db.prepare('SELECT score FROM match_players WHERE match_id=? AND user_id=?').get(matchId, userId);
  if (row.score >= target) finishMatch(matchId, userId);
  bus.emit('match', matchId);
}

/** پایان مبارزه. فقط به برنده امتیاز داده می‌شود. */
export function finishMatch(matchId, winnerId) {
  let awarded = 0;
  tx(() => {
    const m = getMatch(matchId);
    if (!m || m.status !== 'active') return;
    const t = now();
    const long = t - m.created_at >= config.minMatchSeconds * 1000;
    awarded = long ? config.winPoints : 0;
    db.prepare("UPDATE matches SET status='finished', winner_id=?, finished_at=?, points_awarded=?, last_activity=? WHERE id=?")
      .run(winnerId, t, awarded, t, matchId);
    for (const p of matchPlayers(matchId)) {
      db.prepare('UPDATE users SET played=played+1 WHERE id=?').run(p.user_id);
    }
    if (awarded) db.prepare('UPDATE users SET points=points+?, wins=wins+1 WHERE id=?').run(awarded, winnerId);
  });
  bus.emit('match', matchId);
}

/** درخواست پایان از سمت برنده: فقط اگر سرور خودش به هدف رسیده باشد */
export function claimWin(matchId, userId) {
  const m = getMatch(matchId);
  if (!m) throw new HttpError(404, 'match-not-found');
  if (m.status === 'finished') return;
  if (m.status !== 'active') throw new HttpError(409, 'match-not-active');
  if (!isPlayer(matchId, userId)) throw new HttpError(403, 'not-a-player');
  const target = parse(m.settings).target || 5;
  const row = db.prepare('SELECT score FROM match_players WHERE match_id=? AND user_id=?').get(matchId, userId);
  if (row.score < target) throw new HttpError(400, 'target-not-reached');
  finishMatch(matchId, userId);
}

/** ترک بازی: اگر یک نفر بماند، او برنده است */
export function leaveMatch(matchId, userId) {
  const m = getMatch(matchId);
  if (!m) throw new HttpError(404, 'match-not-found');
  if (m.status !== 'active' || !isPlayer(matchId, userId)) return;
  db.prepare('UPDATE match_players SET left=1 WHERE match_id=? AND user_id=?').run(matchId, userId);
  const rest = matchPlayers(matchId).filter((p) => !p.left);
  if (rest.length === 1) finishMatch(matchId, rest[0].user_id);
  else if (rest.length === 0) cancelMatch(matchId);
  else bus.emit('match', matchId);
}
export function cancelMatch(matchId) {
  db.prepare("UPDATE matches SET status='cancelled', finished_at=? WHERE id=? AND status='active'").run(now(), matchId);
  bus.emit('match', matchId);
}
export function cancelIdleMatches() {
  const idle = db.prepare("SELECT id FROM matches WHERE status='active' AND last_activity<=?").all(now() - config.idleMatchMs);
  idle.forEach((r) => cancelMatch(r.id));
}
export function touchMatch(matchId) { db.prepare('UPDATE matches SET last_activity=? WHERE id=?').run(now(), matchId); }

/* --------------------------------------------------------- مچ‌میکینگ خودکار */
const queue = new Map();            // queueId -> entry
const STALE_MS = 15000;             // کلاینت هر ۲ ثانیه status می‌زند؛ بعد از ۱۵ ثانیه سکوت از صف حذف می‌شود

export function joinQueue(user, { gameId, count, character }) {
  const game = getGame(gameId);
  if (!game) throw new HttpError(400, 'bad-game');
  count = parseInt(count, 10);
  if (!(count >= 2 && count <= Math.min(4, game.people))) throw new HttpError(400, 'bad-count');
  sweepQueue();
  for (const [id, e] of queue) if (e.userId === user.id) queue.delete(id);
  const peers = [...queue.values()].filter((e) => !e.matchId && e.gameId === gameId && e.count === count);
  if (peers.length >= count - 1) {
    const chosen = peers.sort((a, b) => a.at - b.at).slice(0, count - 1);
    const players = [...chosen.map((e) => ({ userId: e.userId, character: e.character })), { userId: user.id, character }];
    const matchId = createMatchRow({ gameId, count, settings: { target: 5 }, source: 'auto', players });
    chosen.forEach((e) => { e.matchId = matchId; });
    return { status: 'matched', matchId, token: signToken(matchId, user.id) };
  }
  const queueId = 'q_' + rid(8);
  queue.set(queueId, { queueId, userId: user.id, gameId, count, character, at: now(), seen: now() });
  return { status: 'waiting', queueId, queueSize: peers.length + 1 };
}
export function queueStatus(queueId, user) {
  const e = queue.get(String(queueId));
  if (!e || e.userId !== user.id) throw new HttpError(404, 'queue-not-found');
  e.seen = now();
  if (e.matchId) {
    queue.delete(e.queueId);
    return { status: 'matched', matchId: e.matchId, token: signToken(e.matchId, user.id) };
  }
  const size = [...queue.values()].filter((x) => !x.matchId && x.gameId === e.gameId && x.count === e.count).length;
  return { status: 'waiting', queueId: e.queueId, queueSize: size };
}
export function leaveQueue(user) {
  for (const [id, e] of queue) if (e.userId === user.id && !e.matchId) queue.delete(id);
}
export function sweepQueue() {
  const t = now();
  for (const [id, e] of queue) if (t - e.seen > STALE_MS && !e.matchId) queue.delete(id);
  // ورودی‌ی «matched» که هیچ‌وقت خوانده نشد بعد از دو دقیقه پاک می‌شود
  for (const [id, e] of queue) if (e.matchId && t - e.seen > 120000) queue.delete(id);
}
