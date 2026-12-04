import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** package.json version, found from server/ (tsx) or dist/server/ (built). */
function appVersion(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++, dir = path.dirname(dir)) {
    const f = path.join(dir, 'package.json');
    if (fs.existsSync(f)) return (JSON.parse(fs.readFileSync(f, 'utf8')) as { version: string }).version;
  }
  return '0.0.0';
}

export const APP_VERSION = appVersion();
export const REPO_URL = 'https://github.com/bikingshaun/collector-console';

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
    /** Discogs asks API clients to identify themselves; no personal data in here. */
    userAgent: `CollectorConsole/${APP_VERSION} +${REPO_URL}`,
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
