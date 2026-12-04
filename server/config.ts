import 'dotenv/config';
import path from 'node:path';

const envStr = (name: string): string | null => {
  const v = process.env[name]?.trim();
  return v ? v : null;
};

function envNum(name: string): number | null {
  const raw = envStr(name);
  if (raw === null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return n;
}

function num(name: string, fallback: number): number {
  return envNum(name) ?? fallback;
}

const dataDir = path.resolve(process.env.DATA_DIR || './data');

export const config = {
  discogs: {
    userAgent: 'CollectorConsole/0.1 +https://github.com/bikingshaun/collector-console',
  },
  /**
   * Optional overrides from the environment (.env, Docker). When one is set it
   * wins over the settings screen, which then shows that field as locked.
   */
  env: {
    token: envStr('DISCOGS_TOKEN'),
    username: envStr('DISCOGS_USERNAME'),
    currency: envStr('DISCOGS_CURRENCY'),
    ntfyTopic: envStr('NTFY_TOPIC'),
    syncIntervalHours: envNum('DISCOGS_SYNC_INTERVAL_HOURS'),
    priceCheckIntervalHours: envNum('PRICE_CHECK_INTERVAL_HOURS'),
    sellerSyncIntervalHours: envNum('SELLER_SYNC_INTERVAL_HOURS'),
  },
  port: num('PORT', 4390),
  host: (process.env.HOST || '127.0.0.1').trim(),
  dataDir,
  dbPath: path.join(dataDir, 'console.db'),
  coversDir: path.join(dataDir, 'covers'),
};
