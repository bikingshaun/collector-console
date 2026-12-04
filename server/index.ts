import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { openDb } from './db.js';
import { rateLimit } from './discogs/client.js';
import { isSyncing, syncAll } from './discogs/sync.js';
import { startDiscogsSchedule } from './scheduler.js';
import websocket from '@fastify/websocket';
import { roon, type Control } from './roon/roon.js';
import { runMatcher } from './match/matcher.js';
import { registerListening } from './routes/listening.js';
import { registerWants } from './routes/wants.js';
import { registerSellers } from './routes/sellers.js';

const db = openDb();
const app = Fastify({ logger: { level: 'info' } });
const log = (m: string) => app.log.info(m);

/* ---------- Live channel: Roon state out, controls in ---------- */

await app.register(websocket);
const sockets = new Set<import('ws').WebSocket>();
const broadcast = (msg: unknown) => {
  const data = JSON.stringify(msg);
  for (const s of sockets) if (s.readyState === 1) s.send(data);
};
roon.on('status', (status) => broadcast({ type: 'roon_status', status }));
roon.on('zones', (zones) => broadcast({ type: 'zones', zones }));
roon.on('seek', (seek) => broadcast({ type: 'seek', ...seek }));

function afterDiscogsSync() {
  runMatcher(db, log);
  broadcast({ type: 'library_changed' });
}

const CONTROLS = new Set<Control>(['play', 'pause', 'playpause', 'stop', 'previous', 'next']);

app.get('/ws', { websocket: true }, (socket) => {
  sockets.add(socket);
  socket.send(JSON.stringify({ type: 'roon_status', status: roon.status }));
  socket.send(JSON.stringify({ type: 'zones', zones: roon.list() }));
  socket.on('close', () => sockets.delete(socket));
  socket.on('message', async (raw) => {
    let msg: any;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    try {
      switch (msg.type) {
        case 'control':
          if (!CONTROLS.has(msg.control)) throw new Error(`Unknown control ${msg.control}`);
          await roon.control(String(msg.zone_id), msg.control);
          break;
        case 'seek':
          await roon.seek(String(msg.zone_id), Number(msg.seconds));
          break;
        case 'volume':
          await roon.setZoneVolume(String(msg.zone_id), Number(msg.value));
          break;
        case 'mute':
          await roon.mute(String(msg.zone_id), !!msg.mute);
          break;
        case 'ping':
          socket.send(JSON.stringify({ type: 'pong', t: msg.t }));
          break;
      }
    } catch (err) {
      socket.send(JSON.stringify({ type: 'error', message: err instanceof Error ? err.message : String(err) }));
    }
  });
});

/* Roon album art. Image keys identify the image content, so a cached file never goes stale. */
const roonImagesDir = path.join(config.dataDir, 'roon-images');
fs.mkdirSync(roonImagesDir, { recursive: true });
app.get<{ Params: { key: string }; Querystring: { size?: string } }>('/api/roon/image/:key', async (req, reply) => {
  const key = req.params.key.replace(/[^A-Za-z0-9_-]/g, '');
  const size = [160, 400, 800].includes(Number(req.query.size)) ? Number(req.query.size) : 800;
  const file = path.join(roonImagesDir, `${key}_${size}.jpg`);
  let body: Buffer;
  if (fs.existsSync(file)) {
    body = fs.readFileSync(file);
  } else {
    try {
      body = (await roon.getImage(key, size)).body;
    } catch (err) {
      return reply.code(503).send({ error: String(err) });
    }
    fs.writeFileSync(file, body);
  }
  return reply.header('content-type', 'image/jpeg').header('cache-control', 'public, max-age=31536000, immutable').send(body);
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
    username: config.discogs.username,
    tokenConfigured: !!config.discogs.token,
    syncing: isSyncing(),
    counts: {
      collection: count(`SELECT COUNT(*) FROM collection_items`),
      wants: count(`SELECT COUNT(*) FROM want_items`),
      coversCached: count(`SELECT COUNT(*) FROM releases WHERE cover_file IS NOT NULL`),
      detailsPending: count(
        `SELECT COUNT(*) FROM releases WHERE detail_fetched_at IS NULL
         AND release_id IN (SELECT release_id FROM collection_items UNION SELECT release_id FROM want_items)`,
      ),
      review: count(
        `SELECT COUNT(DISTINCT l.release_id) FROM album_links l JOIN roon_albums a ON a.id = l.roon_album_id
         WHERE l.status = 'pending' AND a.missing = 0 AND l.release_id IN (SELECT release_id FROM collection_items)`,
      ),
      roonAlbums: count(`SELECT COUNT(*) FROM roon_albums WHERE missing = 0`),
      alerts: count(`SELECT COUNT(DISTINCT release_id) FROM price_alerts WHERE seen_at IS NULL`),
      linked: count(
        `SELECT COUNT(DISTINCT l.release_id) FROM album_links l JOIN roon_albums a ON a.id = l.roon_album_id
         WHERE l.status IN ('auto','accepted','manual') AND a.missing = 0 AND l.release_id IN (SELECT release_id FROM collection_items)`,
      ),
    },
    lastRuns,
    rateLimit,
  };
});

app.get('/api/collection', async () => {
  const rows = db
    .prepare(
      `SELECT c.instance_id, c.date_added, c.rating, c.folder_id, ${RELEASE_COLS},
         (SELECT COUNT(*) FROM album_links l JOIN roon_albums a ON a.id = l.roon_album_id
           WHERE l.release_id = r.release_id AND l.status IN ('auto','accepted','manual') AND a.missing = 0) AS digital,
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
  if (!config.discogs.token) return reply.code(400).send({ error: 'DISCOGS_TOKEN is not set in .env' });
  const already = isSyncing();
  syncAll(db, log)
    .then(afterDiscogsSync)
    .catch((err) => log(`[sync] crashed: ${err}`));
  return reply.code(202).send({ started: !already, alreadyRunning: already });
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

registerListening(app, db, log, () => broadcast({ type: 'library_changed' }));
registerWants(app, db, log, broadcast);
registerSellers(app, db, log, broadcast);
const stopSchedule = startDiscogsSchedule(db, log, afterDiscogsSync);
if (config.roonEnabled) roon.start(log);
else log('[roon] disabled (ROON_ENABLED=0)');

const shutdown = async () => {
  stopSchedule();
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
