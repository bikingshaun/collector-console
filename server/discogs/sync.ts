import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { DB } from '../db.js';
import { discogsGet, fetchImage, paginate } from './client.js';
import type { BasicInformation, CollectionRelease, DArtist, DFormat, ReleaseDetail, Want } from './types.js';

type Kind = 'collection' | 'wants' | 'details' | 'covers';
type Log = (msg: string) => void;

export interface SyncResult {
  kind: Kind;
  status: 'ok' | 'error';
  items: number;
  remoteTotal?: number;
  added?: number;
  removed?: number;
  error?: string;
}

const now = () => new Date().toISOString();

/** "Yellow Magic Orchestra (2)" -> "Yellow Magic Orchestra"; Discogs adds the same suffix to labels. */
export function cleanArtistName(name: string): string {
  return name.replace(/\s\(\d+\)(?=\)?$)/, '').trim();
}

export function artistDisplay(artists: DArtist[]): string {
  return artists
    .map((a, i) => {
      const name = cleanArtistName(a.anv || a.name);
      const join = i < artists.length - 1 ? (a.join?.trim() ? ` ${a.join.trim()} ` : ', ') : '';
      return name + join;
    })
    .join('')
    .replace(/\s+,/g, ',')
    .trim();
}

export function formatNotes(formats: DFormat[]): string {
  return formats
    .map((f) => {
      const qty = Number(f.qty) > 1 ? `${f.qty}×` : '';
      return [qty + f.name, ...(f.descriptions ?? []), f.text].filter(Boolean).join(', ');
    })
    .join(' + ');
}

function isRealImage(url: string | undefined | null): url is string {
  return !!url && !url.includes('spacer.gif');
}

function startRun(db: DB, kind: Kind): number {
  return Number(db.prepare(`INSERT INTO sync_runs (kind, started_at, status) VALUES (?, ?, 'running')`).run(kind, now()).lastInsertRowid);
}

function finishRun(db: DB, id: number, r: SyncResult) {
  db.prepare(
    `UPDATE sync_runs SET finished_at=?, status=?, items=?, remote_total=?, added=?, removed=?, error=? WHERE id=?`,
  ).run(now(), r.status, r.items, r.remoteTotal ?? null, r.added ?? null, r.removed ?? null, r.error ?? null, id);
}

async function tracked(db: DB, kind: Kind, log: Log, fn: (runId: number) => Promise<Omit<SyncResult, 'kind' | 'status'>>): Promise<SyncResult> {
  const runId = startRun(db, kind);
  let result: SyncResult;
  try {
    result = { kind, status: 'ok', ...(await fn(runId)) };
  } catch (err) {
    result = { kind, status: 'error', items: 0, error: err instanceof Error ? err.message : String(err) };
    log(`[sync:${kind}] failed: ${result.error}`);
  }
  finishRun(db, runId, result);
  return result;
}

function upsertReleaseStmt(db: DB) {
  const stmt = db.prepare(`
    INSERT INTO releases (release_id, master_id, title, artist, artists_json, year, labels_json, label, catno,
                          formats_json, format_notes, genres_json, styles_json, thumb_url, cover_url, updated_at)
    VALUES (@release_id, @master_id, @title, @artist, @artists_json, @year, @labels_json, @label, @catno,
            @formats_json, @format_notes, @genres_json, @styles_json, @thumb_url, @cover_url, @updated_at)
    ON CONFLICT(release_id) DO UPDATE SET
      master_id=excluded.master_id, title=excluded.title, artist=excluded.artist, artists_json=excluded.artists_json,
      year=excluded.year, labels_json=excluded.labels_json, label=excluded.label, catno=excluded.catno,
      formats_json=excluded.formats_json, format_notes=excluded.format_notes, genres_json=excluded.genres_json,
      styles_json=excluded.styles_json, thumb_url=excluded.thumb_url,
      -- A changed cover URL invalidates the cached file.
      cover_file = CASE WHEN releases.cover_url IS excluded.cover_url THEN releases.cover_file ELSE NULL END,
      cover_url=excluded.cover_url, updated_at=excluded.updated_at
  `);
  return (b: BasicInformation) =>
    stmt.run({
      release_id: b.id,
      master_id: b.master_id || null,
      title: b.title,
      artist: artistDisplay(b.artists ?? []),
      artists_json: JSON.stringify(b.artists ?? []),
      year: b.year || null,
      labels_json: JSON.stringify((b.labels ?? []).map(({ id, name, catno }) => ({ id, name: cleanArtistName(name), catno }))),
      label: b.labels?.[0] ? cleanArtistName(b.labels[0].name) : null,
      catno: b.labels?.[0]?.catno ?? null,
      formats_json: JSON.stringify(b.formats ?? []),
      format_notes: formatNotes(b.formats ?? []),
      genres_json: JSON.stringify(b.genres ?? []),
      styles_json: JSON.stringify(b.styles ?? []),
      thumb_url: isRealImage(b.thumb) ? b.thumb : null,
      cover_url: isRealImage(b.cover_image) ? b.cover_image : null,
      updated_at: now(),
    });
}

/** Full pull of collection folder 0 (All). Removes local rows no longer on Discogs. */
export function syncCollection(db: DB, log: Log = console.log) {
  return tracked(db, 'collection', log, async (runId) => {
    const upsertRelease = upsertReleaseStmt(db);
    const existing = db.prepare(`SELECT 1 FROM collection_items WHERE instance_id=?`).pluck();
    const upsertItem = db.prepare(`
      INSERT INTO collection_items (instance_id, release_id, folder_id, date_added, rating, notes_json, last_seen_sync)
      VALUES (@instance_id, @release_id, @folder_id, @date_added, @rating, @notes_json, @run)
      ON CONFLICT(instance_id) DO UPDATE SET release_id=excluded.release_id, folder_id=excluded.folder_id,
        date_added=excluded.date_added, rating=excluded.rating, notes_json=excluded.notes_json,
        last_seen_sync=excluded.last_seen_sync
    `);
    let items = 0;
    let added = 0;
    let remoteTotal = 0;
    const path = `/users/${encodeURIComponent(config.discogs.username)}/collection/folders/0/releases`;
    for await (const page of paginate<CollectionRelease>(path, 'releases', { sort: 'added', sort_order: 'desc' })) {
      remoteTotal = page.pagination.items;
      db.transaction(() => {
        for (const r of page.items) {
          upsertRelease(r.basic_information);
          if (!existing.get(r.instance_id)) added++;
          upsertItem.run({
            instance_id: r.instance_id,
            release_id: r.id,
            folder_id: r.folder_id,
            date_added: r.date_added,
            rating: r.rating ?? 0,
            notes_json: r.notes?.length ? JSON.stringify(r.notes) : null,
            run: runId,
          });
          items++;
        }
      })();
      log(`[sync:collection] page ${page.pagination.page}/${page.pagination.pages} (${items}/${remoteTotal})`);
    }
    // Only reached when every page succeeded, so it is safe to prune.
    const removed = db.prepare(`DELETE FROM collection_items WHERE last_seen_sync <> ?`).run(runId).changes;
    log(`[sync:collection] ${items} items (Discogs reports ${remoteTotal}); +${added} / -${removed}`);
    return { items, remoteTotal, added, removed };
  });
}

/** Full pull of the want list, including owner-only notes and rating. */
export function syncWants(db: DB, log: Log = console.log) {
  return tracked(db, 'wants', log, async (runId) => {
    const upsertRelease = upsertReleaseStmt(db);
    const existing = db.prepare(`SELECT 1 FROM want_items WHERE release_id=?`).pluck();
    const upsertWant = db.prepare(`
      INSERT INTO want_items (release_id, date_added, rating, notes, last_seen_sync)
      VALUES (@release_id, @date_added, @rating, @notes, @run)
      ON CONFLICT(release_id) DO UPDATE SET date_added=excluded.date_added, rating=excluded.rating,
        notes=excluded.notes, last_seen_sync=excluded.last_seen_sync
    `);
    let items = 0;
    let added = 0;
    let remoteTotal = 0;
    const path = `/users/${encodeURIComponent(config.discogs.username)}/wants`;
    for await (const page of paginate<Want>(path, 'wants')) {
      remoteTotal = page.pagination.items;
      db.transaction(() => {
        for (const w of page.items) {
          upsertRelease(w.basic_information);
          if (!existing.get(w.id)) added++;
          upsertWant.run({
            release_id: w.id,
            date_added: w.date_added,
            rating: w.rating ?? 0,
            notes: w.notes || null,
            run: runId,
          });
          items++;
        }
      })();
      log(`[sync:wants] page ${page.pagination.page}/${page.pagination.pages} (${items}/${remoteTotal})`);
    }
    const removed = db.prepare(`DELETE FROM want_items WHERE last_seen_sync <> ?`).run(runId).changes;
    log(`[sync:wants] ${items} items (Discogs reports ${remoteTotal}); +${added} / -${removed}`);
    return { items, remoteTotal, added, removed };
  });
}

/**
 * Country, release date, identifiers and tracklist only come from GET /releases/{id}.
 * One request per release, so this backfills gradually (newest additions first)
 * and only ever fetches releases it has not fetched before.
 */
export function syncDetails(db: DB, log: Log = console.log, limit = Infinity) {
  return tracked(db, 'details', log, async () => {
    const todo = db
      .prepare(
        `SELECT r.release_id FROM releases r
         LEFT JOIN (SELECT release_id, MAX(date_added) d FROM collection_items GROUP BY release_id) c USING (release_id)
         LEFT JOIN want_items w USING (release_id)
         WHERE r.detail_fetched_at IS NULL AND (c.release_id IS NOT NULL OR w.release_id IS NOT NULL)
         ORDER BY c.d IS NULL, c.d DESC, w.date_added DESC`,
      )
      .pluck()
      .all() as number[];
    const batch = todo.slice(0, Number.isFinite(limit) ? limit : undefined);
    if (batch.length) log(`[sync:details] fetching ${batch.length} of ${todo.length} releases missing details`);
    const update = db.prepare(`
      UPDATE releases SET country=?, released=?, release_notes=?, identifiers_json=?, tracklist_json=?, detail_fetched_at=?
      WHERE release_id=?`);
    let items = 0;
    for (const id of batch) {
      const d = await discogsGet<ReleaseDetail>(`/releases/${id}`, { curr_abbr: config.discogs.currency });
      update.run(
        d.country ?? null,
        d.released ?? null,
        d.notes ?? null,
        JSON.stringify(d.identifiers ?? []),
        JSON.stringify((d.tracklist ?? []).map(({ position, title, duration, type_ }) => ({ position, title, duration, type_ }))),
        now(),
        id,
      );
      items++;
      if (items % 25 === 0) log(`[sync:details] ${items}/${batch.length}`);
    }
    return { items, remoteTotal: todo.length };
  });
}

/** Download cover art for every release that has a cover URL but no cached file. */
export function syncCovers(db: DB, log: Log = console.log) {
  return tracked(db, 'covers', log, async () => {
    fs.mkdirSync(config.coversDir, { recursive: true });
    const todo = db
      .prepare(`SELECT release_id, cover_url FROM releases WHERE cover_url IS NOT NULL AND cover_file IS NULL`)
      .all() as { release_id: number; cover_url: string }[];
    if (todo.length) log(`[sync:covers] downloading ${todo.length} covers`);
    const mark = db.prepare(`UPDATE releases SET cover_file=? WHERE release_id=?`);
    let items = 0;
    let failed = 0;
    // Small worker pool; the image CDN is not the rate-limited API, but stay polite.
    const queue = [...todo];
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        try {
          const buf = await fetchImage(job.cover_url);
          const ext = path.extname(new URL(job.cover_url).pathname).toLowerCase() || '.jpg';
          const file = `${job.release_id}${ext}`;
          fs.writeFileSync(path.join(config.coversDir, file), buf);
          mark.run(file, job.release_id);
          items++;
        } catch (err) {
          failed++;
          if (failed <= 5) log(`[sync:covers] ${job.release_id}: ${err instanceof Error ? err.message : err}`);
        }
        await new Promise((r) => setTimeout(r, 250));
        if ((items + failed) % 100 === 0) log(`[sync:covers] ${items + failed}/${todo.length}`);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (failed) log(`[sync:covers] ${failed} failed; they will be retried next sync`);
    return { items, remoteTotal: todo.length, removed: failed };
  });
}

/* ---------- Orchestration ---------- */

let current: Promise<SyncResult[]> | null = null;

export function isSyncing() {
  return current !== null;
}

/**
 * Collection and want list first (cheap: ~1 request per 100 items), then covers,
 * then the slow per-release detail backfill. Only one sync runs at a time.
 */
export function syncAll(db: DB, log: Log = console.log, opts: { detailLimit?: number } = {}): Promise<SyncResult[]> {
  if (current) return current;
  current = (async () => {
    const results: SyncResult[] = [];
    results.push(await syncCollection(db, log));
    results.push(await syncWants(db, log));
    results.push(await syncCovers(db, log));
    results.push(await syncDetails(db, log, opts.detailLimit));
    return results;
  })().finally(() => {
    current = null;
  });
  return current;
}

export function lastSuccess(db: DB, kind: Kind): string | null {
  return (
    (db
      .prepare(`SELECT finished_at FROM sync_runs WHERE kind=? AND status='ok' ORDER BY id DESC LIMIT 1`)
      .pluck()
      .get(kind) as string | undefined) ?? null
  );
}
