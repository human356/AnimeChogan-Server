import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); } catch { /* بدون .env */ }

const env = process.env;
const int = (k, d) => { const v = parseInt(env[k] ?? '', 10); return Number.isFinite(v) ? v : d; };

const botToken = env.BOT_TOKEN || '';
let secret = env.APP_SECRET || '';
if (!secret) {
  secret = botToken ? createHash('sha256').update('chogan|' + botToken).digest('hex') : randomBytes(32).toString('hex');
}

export const config = {
  port: int('PORT', 3000),
  host: env.HOST || '0.0.0.0',
  botToken,
  botUsername: (env.BOT_USERNAME || '').replace(/^@/, ''),
  miniAppShortName: env.MINIAPP_SHORT_NAME || '',
  webhookUrl: (env.WEBHOOK_URL || '').replace(/\/$/, ''),
  webhookSecret: env.WEBHOOK_SECRET || '',
  tgApiBase: (env.TG_API_BASE || 'https://api.telegram.org').replace(/\/$/, ''),
  dbPath: env.DB_PATH ? path.resolve(env.DB_PATH) : fileURLToPath(new URL('../data/chogan.db', import.meta.url)),
  staticDir: env.STATIC_DIR || fileURLToPath(new URL('../../www', import.meta.url)),
  corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  inviteTtlMs: int('INVITE_TTL_SECONDS', 900) * 1000,
  winPoints: int('WIN_POINTS', 25),
  minMatchSeconds: int('MIN_MATCH_SECONDS', 20),
  idleMatchMs: int('IDLE_MATCH_MINUTES', 30) * 60000,
  allowGuests: env.ALLOW_GUESTS !== '0',
  authMaxAgeSec: int('AUTH_MAX_AGE_SECONDS', 86400),
  trustProxy: env.TRUST_PROXY === '1',
  secret
};
