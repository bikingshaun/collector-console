import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { DB } from '../db.js';
import { getSettings, noteDiscogsFailure, type Account } from '../settings.js';
import { fetchImage, MIN_GAP_MS, type RequestQueue } from './client.js';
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

function requireUsername(db: DB): string {
  const u = getSettings(db).username;
  if (!u) throw new Error('Not connected to Discogs yet');
  return u;
}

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
  if (progress) progress.phase = kind;
  try {
    result = { kind, status: 'ok', ...(await fn(runId)) };
  } catch (err) {
    noteDiscogsFailure(db, err);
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
export function syncCollection(acct: Account, log: Log = console.log) {
  const { db } = acct;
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
    const path = `/users/${encodeURIComponent(requireUsername(db))}/collection/folders/0/releases`;
    for await (const page of acct.discogs.paginate<CollectionRelease>(path, 'releases', { sort: 'added', sort_order: 'desc' })) {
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
      step('collection', items, remoteTotal);
      log(`[sync:collection] page ${page.pagination.page}/${page.pagination.pages} (${items}/${remoteTotal})`);
    }
    // Only reached when every page succeeded, so it is safe to prune.
    const removed = db.prepare(`DELETE FROM collection_items WHERE last_seen_sync <> ?`).run(runId).changes;
    log(`[sync:collection] ${items} items (Discogs reports ${remoteTotal}); +${added} / -${removed}`);
    return { items, remoteTotal, added, removed };
  });
}

/** Full pull of the want list, including owner-only notes and rating. */
export function syncWants(acct: Account, log: Log = console.log) {
  const { db } = acct;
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
    const path = `/users/${encodeURIComponent(requireUsername(db))}/wants`;
    for await (const page of acct.discogs.paginate<Want>(path, 'wants')) {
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
      step('wants', items, remoteTotal);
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
export function syncDetails(acct: Account, log: Log = console.log, limit = Infinity) {
  const { db } = acct;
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
    const { currency } = getSettings(db);
    step('details', 0, batch.length);
    for (const id of batch) {
      const d = await acct.discogs.get<ReleaseDetail>(`/releases/${id}`, { curr_abbr: currency });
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
      step('details', items, batch.length);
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
    step('covers', 0, todo.length);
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
        step('covers', items + failed, todo.length);
        await new Promise((r) => setTimeout(r, coverPauseMs));
        if ((items + failed) % 100 === 0) log(`[sync:covers] ${items + failed}/${todo.length}`);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (failed) log(`[sync:covers] ${failed} failed; they will be retried next sync`);
    return { items, remoteTotal: todo.length, removed: failed };
  });
}

/* ---------- Estimate and progress ---------- */

/** Seconds per cover download (3 parallel downloads from the image CDN, ~0.6 s each). */
export const COVER_SECONDS = 0.2;
let coverPauseMs = 250;
/** Tests: no pause between cover downloads. */
export function setCoverPause(ms: number) {
  coverPauseMs = ms;
}

export interface EstimateInput {
  collection: number; // records in the collection on Discogs
  wants: number; // releases on the want list
  newReleases: number; // releases that still need pressing details and a cover
}

/**
 * How long a sync will take. Every API call is spaced by the rate limit, so
 * time is (calls × gap) plus cover downloads:
 *   2 calls to read the totals, 1 per 100 collection items, 1 per 100 wants,
 *   1 per release missing pressing details.
 */
export function estimateSync(i: EstimateInput, gapMs = MIN_GAP_MS) {
  const listCalls = Math.max(1, Math.ceil(i.collection / 100)) + Math.max(1, Math.ceil(i.wants / 100));
  const apiCalls = 2 + listCalls + i.newReleases;
  const seconds = (apiCalls * gapMs) / 1000 + i.newReleases * COVER_SECONDS;
  return { apiCalls, listCalls, detailCalls: i.newReleases, covers: i.newReleases, seconds: Math.round(seconds) };
}

type Step = 'collection' | 'wants' | 'covers' | 'details';
interface Progress {
  startedAt: string;
  firstSync: boolean;
  phase: 'counting' | Kind;
  totals: { collection: number; wants: number } | null;
  estimate: ReturnType<typeof estimateSync> | null;
  steps: Record<Step, { done: number; total: number | null }>;
  lastProgressAt: number;
}
let progress: Progress | null = null;

function step(kind: Step, done: number, total: number | null) {
  if (!progress) return;
  progress.steps[kind] = { done, total };
  progress.lastProgressAt = Date.now();
}

/** A sync with no visible progress for this long is reported as stalled, with the reason. */
export const STALL_MS = 2 * 60_000;

/** Live progress for the status bar: elapsed time, ETA and whether it is waiting on Discogs. */
export function syncProgress(queue: RequestQueue, nowMs = Date.now()) {
  if (!progress) return null;
  const p = progress;
  const gap = queue.minGapMs / 1000 || MIN_GAP_MS / 1000;
  const left = (k: Step, fallback: number) => {
    const s = p.steps[k];
    return Math.max(0, (s.total ?? fallback) - s.done);
  };
  const est = p.estimate;
  const remaining =
    (Math.ceil(left('collection', p.totals?.collection ?? 0) / 100) + Math.ceil(left('wants', p.totals?.wants ?? 0) / 100)) * gap +
    left('details', est?.detailCalls ?? 0) * gap +
    left('covers', est?.covers ?? 0) * COVER_SECONDS;
  const quietMs = nowMs - p.lastProgressAt;
  const retry = queue.health.lastRetry;
  const recentRetry = retry && nowMs - Date.parse(retry.at) < STALL_MS + 60_000 ? retry : null;
  return {
    startedAt: p.startedAt,
    firstSync: p.firstSync,
    phase: p.phase,
    totals: p.totals,
    estimate: est,
    steps: p.steps,
    elapsedSeconds: Math.round((nowMs - Date.parse(p.startedAt)) / 1000),
    etaSeconds: Math.round(remaining),
    waiting: recentRetry ? { reason: recentRetry.reason, retryInSeconds: recentRetry.waitSeconds } : null,
    stalled: quietMs > STALL_MS ? { seconds: Math.round(quietMs / 1000), reason: recentRetry?.reason ?? 'Waiting for Discogs to respond' } : null,
  };
}

/** Read the collection and want-list totals (one call each) and estimate the sync. */
export async function countForEstimate(acct: Account) {
  const { db } = acct;
  const u = encodeURIComponent(requireUsername(db));
  const folder = await acct.discogs.get<{ count: number }>(`/users/${u}/collection/folders/0`);
  const wants = await acct.discogs.get<{ pagination: { items: number } }>(`/users/${u}/wants`, { per_page: 1, page: 1 });
  const detailed = db.prepare(`SELECT COUNT(*) FROM releases WHERE detail_fetched_at IS NOT NULL`).pluck().get() as number;
  const totals = { collection: folder.count, wants: wants.pagination.items };
  return { totals, estimate: estimateSync({ ...totals, newReleases: Math.max(0, totals.collection + totals.wants - detailed) }, acct.discogs.queue.minGapMs || MIN_GAP_MS) };
}

/* ---------- Orchestration ---------- */

let current: Promise<SyncResult[]> | null = null;

export function isSyncing() {
  return current !== null;
}

/**
 * Totals and estimate first, then collection and want list (cheap: ~1 request
 * per 100 items), then covers, then the slow per-release detail backfill. The
 * collection and want list are usable as soon as onListsDone fires. Only one
 * sync runs at a time.
 */
export function syncAll(
  acct: Account,
  log: Log = console.log,
  opts: { detailLimit?: number; onListsDone?: () => void } = {},
): Promise<SyncResult[]> {
  if (current) return current;
  const { db } = acct;
  progress = {
    startedAt: now(),
    firstSync: !lastSuccess(db, 'collection'),
    phase: 'counting',
    totals: null,
    estimate: null,
    steps: { collection: { done: 0, total: null }, wants: { done: 0, total: null }, covers: { done: 0, total: null }, details: { done: 0, total: null } },
    lastProgressAt: Date.now(),
  };
  current = (async () => {
    const results: SyncResult[] = [];
    try {
      const { totals, estimate } = await countForEstimate(acct);
      progress!.totals = totals;
      progress!.estimate = estimate;
      progress!.lastProgressAt = Date.now();
      log(`[sync] ${totals.collection} in collection, ${totals.wants} wanted: about ${Math.ceil(estimate.seconds / 60)} min (${estimate.apiCalls} API calls)`);
    } catch (err) {
      noteDiscogsFailure(db, err);
      log(`[sync] could not read totals: ${err instanceof Error ? err.message : err}`);
    }
    results.push(await syncCollection(acct, log));
    results.push(await syncWants(acct, log));
    opts.onListsDone?.();
    results.push(await syncCovers(db, log));
    results.push(await syncDetails(acct, log, opts.detailLimit));
    return results;
  })().finally(() => {
    current = null;
    progress = null;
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
