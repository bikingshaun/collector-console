import type { FastifyInstance } from 'fastify';
import type { DB } from '../db.js';
import { logPlay, pick, type SpinFilters } from '../spin.js';

/** Spin Next, collection facets, saved moods and the play log. */
export function registerSpin(app: FastifyInstance, db: DB) {
  /* ---------- Spin Next ---------- */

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
    const result = pick(db, parseFilters(req.query), exclude);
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
}
