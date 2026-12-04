import type { FastifyInstance } from 'fastify';
import type { DB } from '../db.js';
import { linkedAlbums, runMatcher } from '../match/matcher.js';
import { normalize } from '../match/normalize.js';
import { playAlbum, scanRoonAlbums } from '../roon/library.js';
import { roon } from '../roon/roon.js';
import { logPlay, pick, type SpinFilters } from '../spin.js';

/** Matching, review queue, Play in Roon and Spin Next. */
export function registerListening(app: FastifyInstance, db: DB, log: (m: string) => void, onChange: () => void) {
  /* ---------- Roon library scan + matching ---------- */

  let scanning: Promise<unknown> | null = null;
  const scanAndMatch = () => {
    if (!scanning) {
      scanning = (async () => {
        const scan = await scanRoonAlbums(db, log);
        const match = runMatcher(db, log);
        onChange();
        return { scan, match };
      })().finally(() => (scanning = null));
    }
    return scanning;
  };

  // Scan when Roon pairs, then every 6 hours while paired.
  roon.on('status', (s) => {
    if (s.state === 'paired') setTimeout(() => scanAndMatch().catch((e) => log(`[roon] scan failed: ${e}`)), 2_000);
  });
  setInterval(() => {
    if (roon.status.state === 'paired') scanAndMatch().catch((e) => log(`[roon] scan failed: ${e}`));
  }, 6 * 3600_000);

  app.post('/api/roon/scan', async () => scanAndMatch());

  /** Re-run matching only (no Roon calls), e.g. after a Discogs sync. */
  app.post('/api/match', async () => {
    const r = runMatcher(db, log);
    onChange();
    return r;
  });

  /* ---------- Review queue ---------- */

  app.get('/api/review', async () => {
    const rows = db
      .prepare(
        `SELECT l.release_id, l.roon_album_id, l.score,
                r.title AS d_title, r.artist AS d_artist, r.year, r.label, r.catno, r.cover_file, r.cover_url,
                a.title AS r_title, a.artist AS r_artist, a.image_key
         FROM album_links l
         JOIN releases r USING (release_id)
         JOIN roon_albums a ON a.id = l.roon_album_id
         WHERE l.status = 'pending' AND a.missing = 0
           AND l.release_id IN (SELECT release_id FROM collection_items)
         ORDER BY l.score DESC`,
      )
      .all() as any[];
    return rows.map((r) => ({
      ...r,
      cover: r.cover_file ? `/covers/${r.cover_file}` : r.cover_url,
      score: Math.round(r.score * 100) / 100,
    }));
  });

  app.post<{ Body: { release_id: number; roon_album_id: number; action: 'accept' | 'reject' | 'prefer' | 'unlink' } }>(
    '/api/links',
    async (req, reply) => {
      const { release_id, roon_album_id, action } = req.body;
      const now = new Date().toISOString();
      const exists = db.prepare(`SELECT status FROM album_links WHERE release_id=? AND roon_album_id=?`).get(release_id, roon_album_id);
      switch (action) {
        case 'accept':
          if (!exists) return reply.code(404).send({ error: 'No such candidate' });
          db.prepare(`UPDATE album_links SET status='accepted', decided_at=? WHERE release_id=? AND roon_album_id=?`).run(now, release_id, roon_album_id);
          // Once one candidate is accepted, the remaining pending ones for this record are moot.
          db.prepare(`UPDATE album_links SET status='rejected', decided_at=? WHERE release_id=? AND status='pending'`).run(now, release_id);
          break;
        case 'reject':
        case 'unlink':
          if (!exists) return reply.code(404).send({ error: 'No such link' });
          db.prepare(`UPDATE album_links SET status='rejected', preferred=0, decided_at=? WHERE release_id=? AND roon_album_id=?`).run(now, release_id, roon_album_id);
          break;
        case 'prefer':
          db.transaction(() => {
            db.prepare(`UPDATE album_links SET preferred=0 WHERE release_id=?`).run(release_id);
            db.prepare(
              `INSERT INTO album_links (release_id, roon_album_id, score, status, preferred, created_at, decided_at)
               VALUES (?, ?, 1, 'manual', 1, ?, ?)
               ON CONFLICT(release_id, roon_album_id) DO UPDATE SET preferred=1, decided_at=excluded.decided_at,
                 status = CASE WHEN album_links.status IN ('rejected','pending') THEN 'manual' ELSE album_links.status END`,
            ).run(release_id, roon_album_id, now, now);
          })();
          break;
        default:
          return reply.code(400).send({ error: 'Unknown action' });
      }
      onChange();
      return { ok: true, digital: linkedAlbums(db, release_id) };
    },
  );

  /** Search Roon albums, for linking one by hand. */
  app.get<{ Querystring: { q?: string } }>('/api/roon/albums', async (req) => {
    const q = normalize(req.query.q ?? '');
    if (q.length < 2) return [];
    const terms = q.split(' ');
    return (
      db.prepare(`SELECT id, title, artist, image_key, norm_title, norm_artist FROM roon_albums WHERE missing = 0`).all() as any[]
    )
      .filter((a) => terms.every((t) => `${a.norm_title} ${a.norm_artist}`.includes(t)))
      .slice(0, 30)
      .map(({ id, title, artist, image_key }) => ({ id, title, artist, image_key }));
  });

  app.get<{ Params: { id: string } }>('/api/releases/:id/digital', async (req) => linkedAlbums(db, Number(req.params.id)));

  /* ---------- Play in Roon ---------- */

  app.post<{ Body: { release_id: number; zone_id: string; roon_album_id?: number } }>('/api/play-digital', async (req, reply) => {
    const { release_id, zone_id, roon_album_id } = req.body;
    if (roon.status.state !== 'paired') return reply.code(503).send({ error: 'Roon is not connected' });
    const copies = linkedAlbums(db, Number(release_id));
    const album = roon_album_id ? copies.find((c) => c.roon_album_id === Number(roon_album_id)) : copies[0];
    if (!album) return reply.code(404).send({ error: 'No digital copy linked' });
    try {
      await playAlbum(album, String(zone_id));
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
    return { ok: true, playing: album };
  });

  /* ---------- Spin Next ---------- */

  const nowPlaying = () =>
    roon
      .list()
      .filter((z) => (z.state === 'playing' || z.state === 'loading') && z.now_playing)
      .map((z) => ({ artist: z.now_playing!.artist, album: z.now_playing!.album }));

  const parseFilters = (q: Record<string, string | undefined>): SpinFilters => {
    const list = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);
    let f: SpinFilters = {
      genres: list(q.genres),
      styles: list(q.styles),
      decades: list(q.decades).map(Number).filter(Number.isFinite),
    };
    if (q.mood) {
      const m = db.prepare(`SELECT filters_json FROM moods WHERE id=?`).pluck().get(Number(q.mood)) as string | undefined;
      if (m) {
        const mf = JSON.parse(m) as SpinFilters;
        f = {
          genres: [...(f.genres ?? []), ...(mf.genres ?? [])],
          styles: [...(f.styles ?? []), ...(mf.styles ?? [])],
          decades: [...(f.decades ?? []), ...(mf.decades ?? [])],
        };
      }
    }
    return f;
  };

  app.get<{ Querystring: Record<string, string | undefined> }>('/api/spin', async (req) => {
    const exclude = (req.query.exclude ?? '').split(',').map(Number).filter(Boolean);
    const result = pick(db, parseFilters(req.query), nowPlaying(), exclude);
    if (!result.pick) return result;
    const r = db.prepare(`SELECT label, catno, country, format_notes, released, cover_file, cover_url FROM releases WHERE release_id=?`).get(result.pick.release_id) as any;
    return {
      ...result,
      pick: { ...result.pick, ...r, cover: r.cover_file ? `/covers/${r.cover_file}` : r.cover_url },
    };
  });

  /** Genres, styles and decades present in the collection, with counts, for filter chips. */
  app.get('/api/facets', async () => {
    const rows = db
      .prepare(`SELECT DISTINCT r.release_id, r.year, r.genres_json, r.styles_json FROM releases r JOIN collection_items c USING (release_id)`)
      .all() as any[];
    const count = (m: Map<string | number, number>, k: string | number) => m.set(k, (m.get(k) ?? 0) + 1);
    const genres = new Map<string | number, number>();
    const styles = new Map<string | number, number>();
    const decades = new Map<string | number, number>();
    for (const r of rows) {
      for (const g of JSON.parse(r.genres_json)) count(genres, g);
      for (const s of JSON.parse(r.styles_json)) count(styles, s);
      if (r.year) count(decades, Math.floor(r.year / 10) * 10);
    }
    const sorted = (m: Map<string | number, number>) => [...m].sort((a, b) => b[1] - a[1]).map(([value, n]) => ({ value, n }));
    return {
      genres: sorted(genres),
      styles: sorted(styles),
      decades: [...decades].sort((a, b) => Number(a[0]) - Number(b[0])).map(([value, n]) => ({ value, n })),
    };
  });

  app.get('/api/moods', async () =>
    (db.prepare(`SELECT id, name, filters_json FROM moods ORDER BY sort, name`).all() as any[]).map((m) => ({
      id: m.id,
      name: m.name,
      filters: JSON.parse(m.filters_json),
    })),
  );

  app.post<{ Body: { name: string; filters: SpinFilters } }>('/api/moods', async (req, reply) => {
    const name = String(req.body.name ?? '').trim();
    if (!name) return reply.code(400).send({ error: 'Name required' });
    const f = req.body.filters ?? {};
    const r = db
      .prepare(
        `INSERT INTO moods (name, filters_json, sort) VALUES (?, ?, (SELECT COALESCE(MAX(sort),0)+1 FROM moods))
         ON CONFLICT(name) DO UPDATE SET filters_json = excluded.filters_json`,
      )
      .run(name, JSON.stringify({ genres: f.genres ?? [], styles: f.styles ?? [], decades: f.decades ?? [] }));
    return { ok: true, id: Number(r.lastInsertRowid) };
  });

  app.delete<{ Params: { id: string } }>('/api/moods/:id', async (req) => {
    db.prepare(`DELETE FROM moods WHERE id=?`).run(Number(req.params.id));
    return { ok: true };
  });

  /* ---------- Play log ---------- */

  app.post<{ Body: { release_id: number } }>('/api/plays', async (req, reply) => {
    const id = Number(req.body.release_id);
    if (!db.prepare(`SELECT 1 FROM collection_items WHERE release_id=?`).get(id)) return reply.code(404).send({ error: 'Not in collection' });
    return { ok: true, play_id: logPlay(db, id) };
  });

  app.delete<{ Params: { id: string } }>('/api/plays/:id', async (req) => {
    db.prepare(`DELETE FROM plays WHERE id=?`).run(Number(req.params.id));
    return { ok: true };
  });

  app.get('/api/plays', async () =>
    db
      .prepare(
        `SELECT p.id, p.release_id, p.played_at, r.title, r.artist FROM plays p JOIN releases r USING (release_id)
         ORDER BY p.played_at DESC LIMIT 100`,
      )
      .all(),
  );

  return { scanAndMatch };
}
