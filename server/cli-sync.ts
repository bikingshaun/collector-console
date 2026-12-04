/**
 * One-off sync from the command line:  npm run sync [-- --details=N]
 * Prints the local vs Discogs counts so phase 1 can be checked by eye.
 */
import { config } from './config.js';
import { openDb } from './db.js';
import { discogsGet, rateLimit } from './discogs/client.js';
import { syncAll } from './discogs/sync.js';

const detailsArg = process.argv.find((a) => a.startsWith('--details='));
const detailLimit = detailsArg ? Number(detailsArg.split('=')[1]) : undefined;

const db = openDb();
const started = Date.now();
const results = await syncAll(db, console.log, { detailLimit });

const folder = await discogsGet<{ count: number }>(
  `/users/${encodeURIComponent(config.discogs.username)}/collection/folders/0`,
);
const local = db.prepare(`SELECT COUNT(*) FROM collection_items`).pluck().get() as number;
const wants = db.prepare(`SELECT COUNT(*) FROM want_items`).pluck().get() as number;
const pending = db
  .prepare(
    `SELECT COUNT(*) FROM releases WHERE detail_fetched_at IS NULL
     AND release_id IN (SELECT release_id FROM collection_items UNION SELECT release_id FROM want_items)`,
  )
  .pluck()
  .get() as number;

console.log('\n── Summary ──');
for (const r of results) console.log(`${r.kind.padEnd(11)} ${r.status}  items=${r.items}${r.error ? `  error=${r.error}` : ''}`);
console.log(`Collection: ${local} local / ${folder.count} on Discogs  ${local === folder.count ? '✔ match' : '✘ MISMATCH'}`);
console.log(`Want list:  ${wants}`);
console.log(`Releases still waiting for pressing details: ${pending}`);
console.log(`API requests: ${rateLimit.requestsThisProcess}, took ${Math.round((Date.now() - started) / 1000)}s`);
db.close();
process.exit(results.some((r) => r.status === 'error') || local !== folder.count ? 1 : 0);
