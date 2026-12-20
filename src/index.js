import { config } from './config.js';
import { createServer } from './http.js';
import { handleUpdate } from './bot.js';
import { startReceiving, tg, tgEnabled } from './tg.js';
import * as S from './service.js';
import { log, warn } from './util.js';
import { refreshGames } from './games.js';

const server = createServer();
server.listen(config.port, config.host, () => log(`chogan-server on http://${config.host}:${config.port}  static=${config.staticDir}`));

refreshGames().then((n) => { log('games loaded:', n); if (!n) warn('هیچ بازی‌ای بارگذاری نشد؛ همه‌ی درخواست‌ها bad-game می‌شوند'); });
setInterval(() => { refreshGames(); }, 10 * 60000).unref();
setInterval(() => { try { S.expireDueInvites(); S.cancelIdleMatches(); S.sweepQueue(); } catch (e) { warn('sweep', e); } }, 10000).unref();
try { S.expireDueInvites(); } catch (e) { warn('startup sweep', e); }

if (tgEnabled()) {
  tg('getMe').then((me) => {
    if (config.botUsername && me.username.toLowerCase() !== config.botUsername.toLowerCase()) warn(`BOT_USERNAME (${config.botUsername}) با ربات واقعی (${me.username}) فرق دارد`);
    if (!config.botUsername) config.botUsername = me.username;
    return startReceiving(handleUpdate);
  }).then((mode) => log('telegram updates via', mode)).catch((e) => warn('telegram setup failed:', e.message));
} else {
  warn('BOT_TOKEN تنظیم نشده: ورود با تلگرام، گروه‌ها و دعوت غیرفعال است؛ مچ‌میکینگ خودکار با مهمان‌ها کار می‌کند.');
}

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { log('bye'); server.close(); process.exit(0); });
