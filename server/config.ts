import 'dotenv/config';
import path from 'node:path';

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number, got "${raw}"`);
  return n;
}

const dataDir = path.resolve(process.env.DATA_DIR || './data');

export const config = {
  discogs: {
    token: (process.env.DISCOGS_TOKEN || '').trim(),
    username: (process.env.DISCOGS_USERNAME || '').trim(),
    currency: (process.env.DISCOGS_CURRENCY || 'USD').trim(),
    userAgent: 'CollectorConsole/0.1 (+self-hosted; Discogs-Roon listening console)',
    syncIntervalHours: num('DISCOGS_SYNC_INTERVAL_HOURS', 6),
  },
  priceCheckIntervalHours: num('PRICE_CHECK_INTERVAL_HOURS', 6),
  /** Curated sellers: profile stats and want-list matching. */
  sellerSyncIntervalHours: num('SELLER_SYNC_INTERVAL_HOURS', 24),
  ntfyTopic: (process.env.NTFY_TOPIC || '').trim(),
  port: num('PORT', 4390),
  host: (process.env.HOST || '127.0.0.1').trim(),
  /** Set ROON_ENABLED=0 to run without the Roon extension (tests, a second copy). */
  roonEnabled: !['0', 'false', 'no', 'off'].includes((process.env.ROON_ENABLED || '1').trim().toLowerCase()),
  dataDir,
  dbPath: path.join(dataDir, 'console.db'),
  coversDir: path.join(dataDir, 'covers'),
};

export function requireDiscogsToken(): string {
  if (!config.discogs.token) {
    throw new Error(
      'DISCOGS_TOKEN is not set. Generate a personal access token at https://www.discogs.com/settings/developers and put it in .env',
    );
  }
  return config.discogs.token;
}
