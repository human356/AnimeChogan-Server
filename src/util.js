import { randomBytes } from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export const rid = (n = 9) => randomBytes(n).toString('base64url');
export const now = () => Date.now();

export function cleanName(v) {
  if (typeof v !== 'string') return '';
  // حذف کاراکترهای کنترلی و نویسه‌های جهت‌دهی که می‌توانند پیام گروه را به‌هم بریزند
  return v.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
}
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const log = (...a) => console.log(new Date().toISOString(), ...a);
export const warn = (...a) => console.warn(new Date().toISOString(), ...a);

const buckets = new Map();
/** محدودکننده‌ی ساده در حافظه. true یعنی اجازه هست. */
export function allow(key, limit, windowMs) {
  const t = Date.now();
  let b = buckets.get(key);
  if (!b || t - b.start > windowMs) { b = { start: t, n: 0 }; buckets.set(key, b); }
  b.n++;
  return b.n <= limit;
}
setInterval(() => { const t = Date.now(); for (const [k, b] of buckets) if (t - b.start > 120000) buckets.delete(k); }, 60000).unref();
