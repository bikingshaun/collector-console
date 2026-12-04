import { lastSuccess, isSyncing } from './discogs/sync.js';
import { getSettings, isConnected, type Account } from './settings.js';

/**
 * Runs a Discogs sync on start-up when the last good one is older than the
 * interval, then checks every 10 minutes. Checking often and comparing against
 * the last success (rather than a bare setInterval) means a sleeping laptop or a
 * restart never skips or doubles a sync. The token and interval are read on each
 * check, so setting the app up in the browser needs no restart.
 */
export function startDiscogsSchedule(acct: Account, log: (m: string) => void, startSync: () => void) {
  const tick = () => {
    if (!isConnected(acct) || isSyncing()) return;
    const intervalMs = getSettings(acct.db).syncIntervalHours * 3600_000;
    const last = lastSuccess(acct.db, 'collection');
    if (!last || Date.now() - Date.parse(last) >= intervalMs) {
      log('[scheduler] Discogs sync due');
      startSync();
    }
  };
  const first = setTimeout(tick, 3_000);
  const timer = setInterval(tick, 10 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
