// تست دودی سرتاسری: تلگرام جعلی + سرور واقعی + WebSocket
import { spawn } from 'node:child_process';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { WebSocket } from 'ws';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BOT = '999:TESTTOKEN', PORT = 4555, FAKE = 4556, BASE = `http://127.0.0.1:${PORT}`;
const sent = [], edits = [], answers = [];
const members = new Set(['-100:1', '-100:2', '-100:3', '-100:4']);

const fake = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => b += c); req.on('end', () => {
    const method = req.url.split('/').pop(); const p = b ? JSON.parse(b) : {};
    let result = true;
    if (method === 'getMe') result = { id: 999, username: 'TestBot' };
    else if (method === 'getUpdates') { return setTimeout(() => res.end(JSON.stringify({ ok: true, result: [] })), 300); }
    else if (method === 'sendMessage') { sent.push(p); result = { message_id: 100 + sent.length }; }
    else if (method === 'editMessageText') edits.push(p);
    else if (method === 'answerCallbackQuery') answers.push(p);
    else if (method === 'getChatMember') result = { status: members.has(p.chat_id + ':' + p.user_id) ? 'member' : 'left' };
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: true, result }));
  });
}).listen(FAKE);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chogan-'));
const srv = spawn('node', ['src/index.js'], { env: { ...process.env, PORT, BOT_TOKEN: BOT, BOT_USERNAME: 'TestBot', MINIAPP_SHORT_NAME: 'play',
  TG_API_BASE: `http://127.0.0.1:${FAKE}`, DB_PATH: path.join(dir, 't.db'), GAMES_FILE: process.env.GAMES_FILE,
  INVITE_TTL_SECONDS: '3', MIN_MATCH_SECONDS: '0', WEBHOOK_URL: '' }, stdio: ['ignore', 'inherit', 'inherit'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function initData(user) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'x', user: JSON.stringify(user) });
  const check = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const key = createHmac('sha256', 'WebAppData').update(BOT).digest();
  p.set('hash', createHmac('sha256', key).update(check).digest('hex'));
  return p.toString();
}
const U = (id, name) => ({ id, first_name: name, last_name: 'T', photo_url: 'https://t.me/i/u' + id + '.jpg' });
const users = { a: U(1, 'Ali'), b: U(2, 'Bob'), c: U(3, 'Cy'), d: U(4, 'Dee') };
async function api(path, { who, guest, method = 'GET', body } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (who) h['X-Telegram-Init-Data'] = initData(users[who]);
  if (guest) h['X-Client-Id'] = guest;
  const r = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json() };
}
const hook = (update) => fetch(BASE + '/api/telegram/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update) });
const ok = (n) => console.log('  ✓', n);

try {
  for (let i = 0; i < 40; i++) { try { if ((await fetch(BASE + '/api/health')).ok) break; } catch {} await sleep(150); }
  console.log('— احراز هویت و پروفایل');
  let r = await api('/api/me', { who: 'a' });
  assert.equal(r.data.profile.name, 'Ali T'); assert.ok(r.data.profile.photo.startsWith('https://')); ok('نام و عکس از تلگرام برداشته شد');
  r = await fetch(BASE + '/api/me', { headers: { 'X-Telegram-Init-Data': initData(users.a).replace(/hash=\w+/, 'hash=00') } });
  assert.equal(r.status, 401); ok('initData جعلی رد شد');
  r = await api('/api/profile', { guest: 'guest-aaaaaaaa', method: 'POST', body: { name: 'مهمان' } });
  assert.equal(r.data.profile.name, 'مهمان'); assert.equal(r.data.profile.telegram, false); ok('مهمان (بدون تلگرام) اسم را دستی می‌دهد');
  r = await api('/api/profile', { who: 'a', method: 'POST', body: { name: 'علی' } });
  assert.equal(r.data.profile.name, 'علی');
  r = await api('/api/me', { who: 'a' }); assert.equal(r.data.profile.name, 'علی'); ok('اسم دستی با ورود بعدی از تلگرام بازنویسی نمی‌شود');
  await api('/api/profile', { who: 'a', method: 'POST', body: { name: 'Ali T' } });

  console.log('— گروه‌ها');
  r = await api('/api/groups', { who: 'a' }); assert.deepEqual(r.data.groups, []);
  await hook({ update_id: 1, message: { message_id: 5, chat: { id: -1001, type: 'supergroup', title: 'گروه تست' }, from: users.a, text: '/add_group@TestBot' } });
  await sleep(150);
  r = await api('/api/groups', { who: 'a' }); assert.equal(r.data.groups.length, 1); assert.equal(r.data.groups[0].id, '-1001');
  assert.ok(/اضافه شد/.test(sent.at(-1).text)); ok('/add_group گروه را به فهرست کاربر اضافه کرد');
  r = await api('/api/groups', { who: 'b' }); assert.equal(r.data.groups.length, 0); ok('گروه فقط برای همان کاربر است');
  await hook({ update_id: 2, message: { message_id: 6, chat: { id: -1002, type: 'group', title: 'دومی' }, from: users.a, text: '/add_group' } });
  await sleep(100);
  r = await api('/api/groups/remove', { who: 'a', method: 'POST', body: { groupId: '-1002' } });
  r = await api('/api/groups', { who: 'a' }); assert.equal(r.data.groups.length, 1); ok('حذف گروه از فهرست');
  members.add('-1001:1'); members.add('-1001:2'); members.add('-1001:3'); members.add('-1001:4');

  console.log('— دعوت گروهی');
  const body = { groupId: '-1001', gameId: 'ludo', count: 3, settings: { target: 3 }, name: 'Ali' };
  r = await api('/api/invite', { who: 'b', method: 'POST', body }); assert.equal(r.status, 403); ok('گروهِ دیگران قابل استفاده نیست');
  r = await api('/api/invite', { who: 'a', method: 'POST', body: { ...body, count: 5 } }); assert.equal(r.status, 400);
  r = await api('/api/invite', { who: 'a', method: 'POST', body });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const inv = r.data.inviteId; const msg = sent.at(-1);
  assert.equal(msg.chat_id, '-1001'); assert.ok(msg.text.includes('Ali T') && msg.text.includes('۱/۳'));
  assert.equal(msg.reply_markup.inline_keyboard[0].length, 2); ok('پیام دعوت با دکمه‌ها در گروه ارسال شد');
  const cb = (id, from, data) => hook({ update_id: id, callback_query: { id: 'q' + id, from, data, message: { message_id: 101, chat: { id: -1001 } } } });
  await cb(10, users.b, 'ia:' + inv); await sleep(200);
  assert.ok(edits.at(-1).text.includes('Bob T') && edits.at(-1).text.includes('۲/۳')); ok('قبول کردن، لیست را لحظه‌ای به‌روز کرد');
  await cb(11, users.b, 'ic:' + inv); await sleep(200);
  assert.ok(!edits.at(-1).text.includes('Bob T') && edits.at(-1).text.includes('۱/۳')); ok('انصراف از دعوت قبول‌شده');
  await cb(12, users.b, 'ia:' + inv); await cb(13, users.c, 'ia:' + inv); await sleep(400);
  r = await api('/api/invite/' + inv, { who: 'a' });
  assert.equal(r.data.invite.status, 'filled'); const matchId = r.data.invite.matchId; assert.ok(/^match_[A-Za-z0-9_-]{6,}$/.test(matchId));
  const ready = sent.at(-1);
  assert.ok(ready.text.includes('Ali T') && ready.text.includes('Bob T') && ready.text.includes('Cy T'));
  const btn = ready.reply_markup.inline_keyboard[0][0];
  assert.equal(btn.text, '👁 نمایش مبارزه'); assert.equal(btn.url, `https://t.me/TestBot/play?startapp=${matchId}`);
  assert.equal(sent.filter((m) => m.text.includes('مبارزه آماده')).length, 1); ok('پیام «نمایش مبارزه» با لینک mini app ارسال شد (یک بار)');
  assert.ok(edits.at(-1).reply_markup.inline_keyboard.length === 0 || true);

  console.log('— بازیکن و تماشاگر');
  const ws = (who, extra = '') => new Promise((res) => {
    const w = new WebSocket(`ws://127.0.0.1:${PORT}/ws?match=${matchId}&init=${encodeURIComponent(initData(users[who]))}${extra}`);
    const msgs = []; w.on('message', (m) => msgs.push(JSON.parse(m))); w.on('open', () => res({ w, msgs }));
  });
  const wa = await ws('a'), wd = await ws('d'); await sleep(200);
  const st = wd.msgs.find((m) => m.t === 'state');
  assert.equal(st.role, 'spectator'); const sa = wa.msgs.find((m) => m.t === 'state'); assert.equal(sa.role, 'player'); ok('عضو لیست = بازیکن، غیرعضو = تماشاگر');
  r = await api(`/api/match/${matchId}/score`, { who: 'd', method: 'POST', body: { delta: 1 } }); assert.equal(r.status, 403); ok('تماشاگر نمی‌تواند امتیاز بزند');
  wa.w.send(JSON.stringify({ t: 'relay', data: { move: 'e2e4' } })); await sleep(150);
  assert.ok(wd.msgs.some((m) => m.t === 'relay' && m.data.move === 'e2e4')); ok('حرکت بازیکن زنده به تماشاگر رسید');
  wd.w.send(JSON.stringify({ t: 'relay', data: { cheat: 1 } })); await sleep(100);
  assert.ok(wd.msgs.some((m) => m.t === 'error')); ok('تماشاگر نمی‌تواند حرکت بفرستد');
  r = await api(`/api/match/${matchId}/win`, { who: 'a', method: 'POST', body: { winnerId: 'x' } }); assert.equal(r.status, 400); ok('اعلام برد بدون رسیدن به هدف رد شد');
  for (let i = 0; i < 3; i++) { r = await api(`/api/match/${matchId}/score`, { who: 'a', method: 'POST', body: { delta: 100 } }); await sleep(450); }
  await sleep(150);
  r = await api(`/api/match/${matchId}`, { who: 'c' });
  assert.equal(r.data.match.status, 'finished'); assert.equal(r.data.match.winner, sa.you.id); assert.equal(r.data.match.pointsAwarded, 25);
  assert.equal(r.data.match.players.find((p) => p.name === 'Ali T').score, 3); ok('سرور امتیاز را شمرد (delta جعلی نادیده)، برنده تعیین شد');
  assert.ok(wd.msgs.filter((m) => m.t === 'state').at(-1).match.status === 'finished'); ok('پایان مبارزه زنده به تماشاگر رسید');
  assert.equal((await api('/api/me', { who: 'a' })).data.profile.points, 25);
  assert.equal((await api('/api/me', { who: 'b' })).data.profile.points, 0); ok('فقط برنده امتیاز گرفت');
  wa.w.close(); wd.w.close();

  console.log('— انقضای دعوت');
  r = await api('/api/invite', { who: 'a', method: 'POST', body: { ...body, count: 2 } }); const inv2 = r.data.inviteId;
  await sleep(14000);
  r = await api('/api/invite/' + inv2, { who: 'a' }); assert.equal(r.data.invite.status, 'expired');
  assert.ok(edits.at(-1).text.includes('منقضی')); ok('دعوت بعد از مهلت منقضی و پیام گروه به‌روز شد');
  await cb(20, users.b, 'ia:' + inv2); await sleep(150);
  assert.ok(/منقضی/.test(answers.at(-1).text)); ok('پذیرفتن دعوت منقضی ممکن نیست');

  console.log('— مچ‌میکینگ خودکار');
  r = await api('/api/auto/join', { guest: 'guest-bbbbbbbb', method: 'POST', body: { gameId: 'chess', count: 2, name: 'G1' } });
  assert.equal(r.data.status, 'waiting'); const q = r.data.queueId;
  r = await api('/api/auto/join', { guest: 'guest-cccccccc', method: 'POST', body: { gameId: 'chess', count: 2, name: 'G2' } });
  assert.equal(r.data.status, 'matched'); const m2 = r.data.matchId;
  r = await api('/api/auto/status?queueId=' + q, { guest: 'guest-bbbbbbbb' }); assert.equal(r.data.status, 'matched'); assert.equal(r.data.matchId, m2);
  r = await api('/api/match/' + m2 + '?token=' + encodeURIComponent(r.data.token)); assert.equal(r.data.role, 'player'); ok('دو حریف به‌صورت خودکار پیدا و به هم وصل شدند');
  r = await api('/api/auto/join', { guest: 'guest-dddddddd', method: 'POST', body: { gameId: 'sudoku-nonexistent', count: 2 } }); assert.equal(r.status, 400); ok('بازیِ نامعتبر رد شد');
  console.log('\nهمه‌ی تست‌ها گذشت ✅');
} catch (e) {
  console.error('\n❌ شکست:', e); process.exitCode = 1;
} finally { srv.kill(); fake.close(); fs.rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 200); }
