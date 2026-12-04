import { config } from './config.js';
import type { DB } from './db.js';
import { lastSuccess, syncAll } from './discogs/sync.js';

/**
 * Runs a Discogs sync on start-up when the last good one is older than the
 * interval, then checks every 10 minutes. Checking often and comparing against
 * the last success (rather than a bare setInterval) means a sleeping laptop or a
 * restart never skips or doubles a sync.
 */
export function startDiscogsSchedule(db: DB, log: (m: string) => void, onDone: () => void = () => {}) {
  if (!config.discogs.token) {
    log('[scheduler] DISCOGS_TOKEN not set; Discogs sync disabled');
    return () => {};
  }
  const intervalMs = config.discogs.syncIntervalHours * 3600_000;
  const tick = () => {
    const last = lastSuccess(db, 'collection');
    if (!last || Date.now() - Date.parse(last) >= intervalMs) {
      log('[scheduler] Discogs sync due');
      syncAll(db, log).then(onDone).catch((err) => log(`[scheduler] sync crashed: ${err}`));
    }
  };
  const first = setTimeout(tick, 3_000);
  const timer = setInterval(tick, 10 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
