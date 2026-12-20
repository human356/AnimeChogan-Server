import { config } from './config.js';
import { tg, TgError, editMessage, isMember, tgEnabled } from './tg.js';
import { esc, HttpError, log, warn } from './util.js';
import { gameName } from './games.js';
import * as S from './service.js';

const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const fa = (n) => String(n).replace(/\d/g, (d) => FA_DIGITS[d]);
const ttlMinutes = () => Math.round(config.inviteTtlMs / 60000);

/* ------------------------------------------------------------- متن پیام‌ها */
export function inviteText(inv) {
  const v = S.inviteView(inv);
  const lines = [];
  const head = { open: '⚔️ <b>دعوت به مبارزه</b>', filled: '✅ <b>ظرفیت تکمیل شد</b>', expired: '⌛ <b>این دعوت منقضی شد</b>', cancelled: '🚫 <b>دعوت لغو شد</b>' }[v.status];
  lines.push(head, '');
  lines.push(`👤 درخواست‌دهنده: <b>${esc(v.creator.name)}</b>`);
  lines.push(`🎮 بازی: <b>${esc(gameName(v.gameId, 'fa'))}</b>`);
  lines.push(`👥 تعداد بازیکن: <b>${fa(v.count)}</b>`);
  lines.push(`🎯 امتیاز هدف: <b>${fa(v.settings.target || 5)}</b>`, '');
  lines.push(`✅ پذیرفته‌اند (${fa(v.accepted.length)}/${fa(v.count)}):`);
  for (let i = 0; i < v.count; i++) {
    const p = v.accepted[i];
    lines.push(p ? `${fa(i + 1)}. ${esc(p.name)}` : `${fa(i + 1)}. ▫️ <i>جای خالی</i>`);
  }
  if (v.status === 'open') lines.push('', `⏳ این دعوت ${fa(ttlMinutes())} دقیقه اعتبار دارد.`);
  return lines.join('\n');
}
function inviteKeyboard(inv) {
  if (inv.status !== 'open') return { inline_keyboard: [] };
  return { inline_keyboard: [[
    { text: '✅ من بازیکنم', callback_data: 'ia:' + inv.id },
    { text: '❌ انصراف', callback_data: 'ic:' + inv.id }
  ]] };
}
export function matchLink(matchId) {
  const base = config.miniAppShortName
    ? `https://t.me/${config.botUsername}/${config.miniAppShortName}`
    : `https://t.me/${config.botUsername}`;
  return `${base}?startapp=${matchId}`;
}
function readyText(inv) {
  const v = S.inviteView(inv);
  const lines = ['🏁 <b>مبارزه آماده است!</b>', '', `🎮 بازی: <b>${esc(gameName(v.gameId, 'fa'))}</b>`,
    `🎯 امتیاز هدف: <b>${fa(v.settings.target || 5)}</b>`, '', '👥 شرکت‌کنندگان:'];
  v.accepted.forEach((p, i) => lines.push(`${fa(i + 1)}. ${esc(p.name)}`));
  lines.push('', '👁 بقیه‌ی اعضای گروه می‌توانند مبارزه را زنده تماشا کنند.');
  return lines.join('\n');
}

/* ------------------------------------------- همگام‌سازی پیام گروه با دیتابیس */
const chains = new Map();
export function syncInvite(inviteId) {
  const prev = chains.get(inviteId) || Promise.resolve();
  const next = prev.then(() => doSync(inviteId)).catch((e) => warn('syncInvite', inviteId, e.message));
  chains.set(inviteId, next);
  next.finally(() => { if (chains.get(inviteId) === next) chains.delete(inviteId); });
  return next;
}
async function doSync(inviteId) {
  const inv = S.getInvite(inviteId);
  if (!inv || !inv.message_id || !tgEnabled()) return;
  await editMessage({
    chat_id: inv.chat_id, message_id: inv.message_id, text: inviteText(inv), parse_mode: 'HTML',
    reply_markup: inviteKeyboard(inv), link_preview_options: { is_disabled: true }
  }).catch((e) => warn('edit invite', e.message));
  if (inv.status === 'filled' && !inv.result_sent) {
    // اول علامت می‌زنیم تا دو هم‌گام‌سازی هم‌زمان پیام «آماده» را دوبار نفرستند
    S.markResultSent(inv.id);
    try {
      await tg('sendMessage', {
        chat_id: inv.chat_id, text: readyText(inv), parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '👁 نمایش مبارزه', url: matchLink(inv.match_id) }]] },
        link_preview_options: { is_disabled: true }
      });
    } catch (e) { warn('send ready message', e.message); }
  }
}
S.bus.on('invite', (id) => { syncInvite(id); });

/** ارسال پیام دعوت. اگر بات در گروه نباشد/اخراج شده باشد خطای مناسب می‌دهد. */
export async function createInviteFlow(user, tgUserId, body) {
  if (!tgEnabled() || !config.botUsername) throw new HttpError(503, 'telegram-not-configured');
  const groupId = String(body.groupId || '');
  if (!S.hasGroup(user.id, groupId)) throw new HttpError(403, 'group-not-yours');
  if (!(await isMember(groupId, tgUserId))) {
    S.removeGroup(user.id, groupId);
    throw new HttpError(403, 'not-a-member');
  }
  const inv = S.createInviteRow(user, body);
  try {
    const msg = await tg('sendMessage', {
      chat_id: inv.chat_id, text: inviteText(inv), parse_mode: 'HTML',
      reply_markup: inviteKeyboard(inv), link_preview_options: { is_disabled: true }
    });
    S.setInviteMessage(inv.id, msg.message_id);
  } catch (e) {
    S.discardInvite(inv.id);
    if (e instanceof TgError && [400, 403].includes(e.code)) {
      if (/kicked|not a member|chat not found|forbidden|blocked/i.test(e.description)) S.dropChat(inv.chat_id);
      throw new HttpError(409, 'bot-not-in-group');
    }
    throw new HttpError(502, 'telegram-error');
  }
  return S.getInvite(inv.id);
}

/* --------------------------------------------------------- آپدیت‌های تلگرام */
const tgWho = (u) => ({ id: 'tg:' + u.id, kind: 'tg', tg: u });

export async function handleUpdate(u) {
  if (u.callback_query) return onCallback(u.callback_query);
  if (u.my_chat_member) return onMyChatMember(u.my_chat_member);
  if (u.message) return onMessage(u.message);
}

async function reply(chatId, text, extra = {}) {
  try { return await tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }); }
  catch (e) { warn('reply failed', e.message); return null; }
}

async function onMessage(m) {
  if (m.migrate_to_chat_id) { S.migrateChat(m.chat.id, m.migrate_to_chat_id); return; }
  const text = typeof m.text === 'string' ? m.text : '';
  const cmd = (text.match(/^\/([A-Za-z_]+)(?:@(\w+))?(?:\s|$)/) || []);
  if (!cmd[1]) return;
  // در گروه فقط وقتی دستور برای همین بات باشد (یا بدون @) پاسخ بده
  if (cmd[2] && config.botUsername && cmd[2].toLowerCase() !== config.botUsername.toLowerCase()) return;
  const name = cmd[1].toLowerCase();
  const inGroup = m.chat.type === 'group' || m.chat.type === 'supergroup';

  if (name === 'add_group') {
    if (!inGroup) return void reply(m.chat.id, 'این دستور را باید <b>داخل گروه</b> بفرستی. ربات را به گروه اضافه کن و آنجا /add_group را بفرست.');
    if (!m.from || m.from.is_bot || m.sender_chat) {
      return void reply(m.chat.id, 'لطفاً دستور را با حساب شخصی‌ات بفرست (نه به‌صورت ادمین ناشناس).', { reply_to_message_id: m.message_id });
    }
    const who = tgWho(m.from);
    const user = S.upsertUser(who);
    S.addGroup(user.id, m.chat.id, m.chat.title || '');
    return void reply(m.chat.id, `✅ گروه «${esc(m.chat.title || '')}» به فهرست گروه‌های <b>${esc(user.name)}</b> اضافه شد.\nحالا از داخل برنامه می‌توانی در این گروه مبارزه راه بیندازی.`,
      { reply_to_message_id: m.message_id });
  }
  if (name === 'remove_group' && inGroup && m.from) {
    S.removeGroup('tg:' + m.from.id, m.chat.id);
    return void reply(m.chat.id, '🗑 گروه از فهرست گروه‌های تو حذف شد.', { reply_to_message_id: m.message_id });
  }
  if (name === 'start' && m.chat.type === 'private') {
    const open = config.botUsername ? { inline_keyboard: [[{ text: '🎮 باز کردن برنامه', url: config.miniAppShortName ? `https://t.me/${config.botUsername}/${config.miniAppShortName}` : `https://t.me/${config.botUsername}?startapp` }]] } : undefined;
    return void reply(m.chat.id, 'سلام! 👋\nبرای مبارزه‌ی گروهی: ربات را به گروهت اضافه کن، در گروه /add_group را بفرست و بعد از داخل برنامه دعوت بفرست.', { reply_markup: open });
  }
}

async function onMyChatMember(c) {
  const st = c.new_chat_member && c.new_chat_member.status;
  if (['left', 'kicked'].includes(st) && ['group', 'supergroup'].includes(c.chat.type)) {
    S.dropChat(c.chat.id);
    log('bot removed from chat', c.chat.id);
  }
}

async function onCallback(q) {
  const data = String(q.data || '');
  const m = data.match(/^(ia|ic):([A-Za-z0-9_-]{4,32})$/);
  const answer = (text, alert = false) => tg('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert }).catch(() => {});
  if (!m || q.from.is_bot) return answer('');
  const accept = m[1] === 'ia';
  const user = S.upsertUser(tgWho(q.from));
  let r;
  try { r = S.respondInvite(m[2], user, accept); }
  catch (e) { return answer(e instanceof HttpError && e.code === 'invite-not-found' ? 'این دعوت دیگر وجود ندارد.' : 'خطا، دوباره امتحان کن.', true); }

  if (r.status === 'expired') return answer('⌛ این دعوت منقضی شده است.', true);
  if (r.status === 'cancelled') return answer('🚫 این دعوت لغو شده است.', true);
  if (r.status === 'filled') return answer(r.youAccepted ? '🏁 ظرفیت تکمیل شد؛ مبارزه شروع شد!' : 'ظرفیت این مبارزه پر شده است. می‌توانی تماشا کنی.', !r.youAccepted);
  return answer(accept ? (r.changed ? '✅ ثبت شد؛ بازیکن هستی.' : 'قبلاً پذیرفته‌ای.') : (r.changed ? 'انصراف ثبت شد.' : 'هنوز نپذیرفته بودی.'));
}
