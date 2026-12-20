import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { HttpError } from './util.js';

/** اعتبارسنجی initData طبق مستند رسمی Telegram Mini Apps. */
export function verifyInitData(initData, botToken = config.botToken) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const key = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calc = createHmac('sha256', key).update(check).digest('hex');
  const a = Buffer.from(calc, 'hex'), b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const authDate = parseInt(params.get('auth_date') || '0', 10);
  if (!authDate || Date.now() / 1000 - authDate > config.authMaxAgeSec) return null;
  let user = null;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { user = null; }
  if (!user || typeof user.id !== 'number') return null;
  return user;
}

const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * هویت درخواست: کاربر تلگرام (امضاشده) یا مهمان (X-Client-Id).
 * برمی‌گرداند { id, kind: 'tg'|'guest', tg } یا null (ناشناس).
 * اگر initData فرستاده شده ولی نامعتبر است خطای 401 می‌دهد، نه این‌که بی‌سروصدا مهمان شود.
 */
export function identify({ initData, clientId }) {
  if (initData) {
    const u = verifyInitData(initData);
    if (!u) throw new HttpError(401, 'bad-init-data');
    return { id: 'tg:' + u.id, kind: 'tg', tg: u };
  }
  if (clientId && CLIENT_ID.test(clientId) && config.allowGuests) {
    return { id: 'web:' + clientId, kind: 'guest', tg: null };
  }
  return null;
}
