import { config } from './config.js';
import { warn } from './util.js';

export class TgError extends Error {
  constructor(method, code, description, params) { super(`${method}: ${code} ${description}`); this.code = code; this.description = description; this.retryAfter = params && params.retry_after; }
}
export const tgEnabled = () => !!config.botToken;

export async function tg(method, params = {}, { retry = true } = {}) {
  if (!config.botToken) throw new TgError(method, 0, 'telegram-not-configured');
  const res = await fetch(`${config.tgApiBase}/bot${config.botToken}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params)
  });
  let data = null;
  try { data = await res.json(); } catch { /* بدنه‌ی نامعتبر */ }
  if (data && data.ok) return data.result;
  const err = new TgError(method, (data && data.error_code) || res.status, (data && data.description) || 'bad-response', data && data.parameters);
  if (err.code === 429 && retry && err.retryAfter && err.retryAfter <= 5) {
    await new Promise((r) => setTimeout(r, err.retryAfter * 1000 + 100));
    return tg(method, params, { retry: false });
  }
  throw err;
}

/** از خطای «پیام تغییری نکرده» بی‌صدا رد می‌شود */
export async function editMessage(params) {
  try { return await tg('editMessageText', params); }
  catch (e) {
    if (e instanceof TgError && /message is not modified/i.test(e.description)) return null;
    throw e;
  }
}

/** آیا بات هنوز می‌تواند در این گروه بنویسد؟ آیا کاربر هنوز عضو گروه است؟ */
export async function isMember(chatId, tgUserId) {
  try {
    const m = await tg('getChatMember', { chat_id: chatId, user_id: tgUserId });
    return ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member === true);
  } catch (e) { warn('getChatMember failed', e.message); return false; }
}

/** مدیریت دریافت آپدیت: webhook روی سرور واقعی، long polling روی سیستم توسعه */
export async function startReceiving(onUpdate) {
  const allowed = ['message', 'callback_query', 'my_chat_member'];
  if (config.webhookUrl) {
    await tg('setWebhook', {
      url: config.webhookUrl + '/api/telegram/webhook',
      secret_token: config.webhookSecret || undefined,
      allowed_updates: allowed, drop_pending_updates: false
    });
    return 'webhook';
  }
  await tg('deleteWebhook', { drop_pending_updates: false });
  let offset = 0;
  (async function loop() {
    for (;;) {
      try {
        const ups = await tg('getUpdates', { offset, timeout: 25, allowed_updates: allowed });
        for (const u of ups) { offset = u.update_id + 1; Promise.resolve(onUpdate(u)).catch((e) => warn('update failed', e)); }
      } catch (e) { warn('getUpdates', e.message); await new Promise((r) => setTimeout(r, 3000)); }
    }
  })();
  return 'polling';
}
