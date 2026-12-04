import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { openDb } from './db.js';
import { isSyncing, syncAll, syncProgress } from './discogs/sync.js';
import {
  connectDiscogs,
  ensureIdentity,
  getSettings,
  isConnected,
  openAccount,
  publicSettings,
  TokenRejectedError,
  updateSettings,
  type SettingsPatch,
} from './settings.js';
import { startDiscogsSchedule } from './scheduler.js';
import websocket from '@fastify/websocket';
import { registerSpin } from './routes/spin.js';
import { registerWants } from './routes/wants.js';
import { registerSellers } from './routes/sellers.js';

const db = openDb();
const acct = openAccount(db);
// Request bodies are never logged (the setup request carries the token).
const app = Fastify({ logger: { level: 'info' } });
const log = (m: string) => app.log.info(m);

/* ---------- Live channel: tells open pages when data changed ---------- */

await app.register(websocket);
const sockets = new Set<import('ws').WebSocket>();
const broadcast = (msg: unknown) => {
  const data = JSON.stringify(msg);
  for (const s of sockets) if (s.readyState === 1) s.send(data);
};

/** Set once the routes are registered: price check and seller refresh, if due. */
let afterSyncJobs = () => {};

function afterDiscogsSync() {
  broadcast({ type: 'library_changed' });
  // These wait while a sync runs; start them now rather than at their next 10-minute check.
  afterSyncJobs();
}

/** Start a Discogs sync (or join the running one). Lists are usable as soon as they arrive. */
function startSync() {
  const already = isSyncing();
  syncAll(acct, log, { onListsDone: () => broadcast({ type: 'library_changed' }) })
    .then(afterDiscogsSync)
    .catch((err) => log(`[sync] crashed: ${err}`));
  return already;
}

app.get('/ws', { websocket: true }, (socket) => {
  sockets.add(socket);
  socket.on('close', () => sockets.delete(socket));
  socket.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'ping') socket.send(JSON.stringify({ type: 'pong', t: msg.t }));
    } catch {
      /* ignore malformed messages */
    }
  });
});

const RELEASE_COLS = `r.release_id, r.master_id, r.title, r.artist, r.year, r.label, r.catno, r.labels_json,
  r.format_notes, r.genres_json, r.styles_json, r.country, r.released, r.cover_file, r.cover_url, r.thumb_url,
  r.detail_fetched_at`;

type Row = Record<string, unknown>;
function shapeRelease(row: Row) {
  const { labels_json, genres_json, styles_json, cover_file, cover_url, thumb_url, ...rest } = row;
  return {
    ...rest,
    labels: JSON.parse(labels_json as string),
    genres: JSON.parse(genres_json as string),
    styles: JSON.parse(styles_json as string),
    // Prefer the local copy; fall back to Discogs' CDN until the cover sync reaches it.
    cover: cover_file ? `/covers/${cover_file}` : (cover_url ?? thumb_url ?? null),
  };
}

app.get('/api/status', async () => {
  const count = (sql: string) => db.prepare(sql).pluck().get() as number;
  const lastRuns = db
    .prepare(
      `SELECT kind, status, started_at, finished_at, items, remote_total, added, removed, error FROM sync_runs
       WHERE id IN (SELECT MAX(id) FROM sync_runs GROUP BY kind)`,
    )
    .all();
  return {
    username: getSettings(db).username,
    tokenConfigured: !!acct.tokens.get(),
    connected: isConnected(acct),
    needsSetup: publicSettings(db).needsSetup,
    tokenError: publicSettings(db).tokenError,
    tokenSource: acct.tokens.source(),
    syncing: isSyncing(),
    progress: syncProgress(acct.discogs.queue),
    counts: {
      collection: count(`SELECT COUNT(*) FROM collection_items`),
      wants: count(`SELECT COUNT(*) FROM want_items`),
      coversCached: count(`SELECT COUNT(*) FROM releases WHERE cover_file IS NOT NULL`),
      detailsPending: count(
        `SELECT COUNT(*) FROM releases WHERE detail_fetched_at IS NULL
         AND release_id IN (SELECT release_id FROM collection_items UNION SELECT release_id FROM want_items)`,
      ),
      alerts: count(`SELECT COUNT(DISTINCT release_id) FROM price_alerts WHERE seen_at IS NULL`),
    },
    lastRuns,
    rateLimit: acct.discogs.queue.rateLimit,
  };
});

app.get('/api/collection', async () => {
  const rows = db
    .prepare(
      `SELECT c.instance_id, c.date_added, c.rating, c.folder_id, ${RELEASE_COLS},
         (SELECT MAX(played_at) FROM plays p WHERE p.release_id = r.release_id) AS last_spun
       FROM collection_items c JOIN releases r USING (release_id)
       ORDER BY c.date_added DESC`,
    )
    .all() as Row[];
  return rows.map(shapeRelease);
});

app.get<{ Params: { id: string } }>('/api/releases/:id', async (req, reply) => {
  const row = db.prepare(`SELECT * FROM releases WHERE release_id=?`).get(Number(req.params.id)) as Row | undefined;
  if (!row) return reply.code(404).send({ error: 'not found' });
  const { identifiers_json, tracklist_json, artists_json, formats_json } = row;
  return {
    ...shapeRelease(row),
    release_notes: row.release_notes,
    artists: JSON.parse(artists_json as string),
    formats: JSON.parse(formats_json as string),
    identifiers: identifiers_json ? JSON.parse(identifiers_json as string) : null,
    tracklist: tracklist_json ? JSON.parse(tracklist_json as string) : null,
    instances: db.prepare(`SELECT instance_id, date_added, rating, folder_id FROM collection_items WHERE release_id=?`).all(row.release_id),
    want: db.prepare(`SELECT date_added, rating, notes FROM want_items WHERE release_id=?`).get(row.release_id) ?? null,
  };
});

app.post('/api/sync', async (_req, reply) => {
  if (!isConnected(acct)) return reply.code(400).send({ error: 'Connect your Discogs account first' });
  const already = startSync();
  return reply.code(202).send({ started: !already, alreadyRunning: already });
});

/* ---------- Setup and settings ---------- */

app.get('/api/settings', async () => publicSettings(db));

app.put<{ Body: SettingsPatch }>('/api/settings', async (req, reply) => {
  try {
    const before = getSettings(db);
    const out = updateSettings(db, req.body ?? {});
    // New currency: re-price everything. New country or matching rule: re-match seller stock.
    if (out.currency !== before.currency) wants.checkPricesNow();
    if (out.currency !== before.currency || out.country !== before.country || out.sellerShipsFrom !== before.sellerShipsFrom) {
      sellers.refreshSellersNow();
    }
    broadcast({ type: 'library_changed' });
    return out;
  } catch (e) {
    return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
  }
});

/** Paste a token: check it with Discogs, save it, start the first sync. */
app.post<{ Body: { token?: string } }>('/api/setup', async (req, reply) => {
  if (acct.tokens.source() === 'env') {
    return reply.code(400).send({ error: 'The token is set in the environment (.env); change it there.' });
  }
  if (isSyncing()) return reply.code(409).send({ error: 'A sync is running; try again when it finishes.' });
  try {
    const r = await connectDiscogs(acct, String(req.body?.token ?? ''));
    log(`[setup] connected to Discogs as ${r.username}${r.changedAccount ? ' (different account: old data cleared)' : ''}`);
    startSync();
    broadcast({ type: 'library_changed' });
    return { ...publicSettings(db), changedAccount: r.changedAccount };
  } catch (e) {
    const code = e instanceof TokenRejectedError ? 400 : 502;
    return reply.code(code).send({ error: e instanceof Error ? e.message : String(e) });
  }
});

// Cached cover art. Files are named by release id and never change in place.
fs.mkdirSync(config.coversDir, { recursive: true });
await app.register(fastifyStatic, {
  root: config.coversDir,
  prefix: '/covers/',
  decorateReply: false,
  maxAge: '30d',
  immutable: true,
});

// Built front end (npm run build). In development Vite serves it instead.
const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', fileURLToPath(import.meta.url).endsWith('.ts') ? 'dist/web' : 'web');
if (fs.existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist, prefix: '/' });
}

registerSpin(app, db);
const wants = registerWants(app, acct, log, broadcast);
const sellers = registerSellers(app, acct, log, broadcast);
afterSyncJobs = () => {
  wants.checkPricesIfDue();
  sellers.refreshSellersIfDue();
};
void ensureIdentity(acct, log);
const stopSchedule = startDiscogsSchedule(acct, log, startSync);

const shutdown = async () => {
  stopSchedule();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
