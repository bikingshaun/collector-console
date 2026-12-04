import type { DB } from './db.js';
import { linkedAlbums } from './match/matcher.js';
import { normArtist, normTitle, splitArtists } from './match/normalize.js';

export const SKIP_DAYS = 14;
export const NEW_DAYS = 30;
const NEW_BOOST = 3;
const NEVER_SPUN_DAYS = 365;

export interface SpinFilters {
  genres?: string[];
  styles?: string[];
  decades?: number[]; // 1980 = 1980–1989
}

export interface NowPlayingRef {
  artist: string;
  album: string;
}

export interface Candidate {
  release_id: number;
  title: string;
  artist: string;
  year: number | null;
  genres: string[];
  styles: string[];
  date_added: string; // earliest copy
  last_spun: string | null;
  weight: number;
  reason: string;
}

const DAY = 86_400_000;

/**
 * Build the weighted pool:
 *  - spun in the last 14 days: left out
 *  - otherwise weight grows with time since the last spin (never spun counts as a year)
 *  - added in the last 30 days: ×3
 *  - anything playing in Roon now, or by an artist playing now: left out
 */
export function candidates(
  db: DB,
  filters: SpinFilters = {},
  nowPlaying: NowPlayingRef[] = [],
  exclude: number[] = [],
  now = Date.now(),
): Candidate[] {
  const rows = db
    .prepare(
      `SELECT r.release_id, r.title, r.artist, r.artists_json, r.year, r.genres_json, r.styles_json,
              MIN(c.date_added) AS date_added,
              (SELECT MAX(played_at) FROM plays p WHERE p.release_id = r.release_id) AS last_spun
       FROM releases r JOIN collection_items c USING (release_id)
       GROUP BY r.release_id`,
    )
    .all() as any[];

  const playingArtists = new Set(nowPlaying.flatMap((n) => [normArtist(n.artist), ...splitArtists(n.artist)]));
  const playingAlbums = new Set(nowPlaying.map((n) => normTitle(n.album)));
  const excluded = new Set(exclude);
  const wantGenres = new Set(filters.genres ?? []);
  const wantStyles = new Set(filters.styles ?? []);
  const wantDecades = new Set(filters.decades ?? []);

  const out: Candidate[] = [];
  for (const r of rows) {
    if (excluded.has(r.release_id)) continue;
    const genres: string[] = JSON.parse(r.genres_json);
    const styles: string[] = JSON.parse(r.styles_json);

    // Genre and style chips widen each other (any match); decades narrow.
    if (wantGenres.size || wantStyles.size) {
      const hit = genres.some((g) => wantGenres.has(g)) || styles.some((s) => wantStyles.has(s));
      if (!hit) continue;
    }
    if (wantDecades.size && !(r.year && wantDecades.has(Math.floor(r.year / 10) * 10))) continue;

    // Leave out what's playing now and its artist.
    const artists = [normArtist(r.artist), ...JSON.parse(r.artists_json).map((a: { name: string }) => normArtist(a.name))];
    if (artists.some((a) => playingArtists.has(a))) continue;
    if (playingAlbums.has(normTitle(r.title))) continue;

    const daysSince = r.last_spun ? (now - Date.parse(r.last_spun)) / DAY : null;
    if (daysSince !== null && daysSince < SKIP_DAYS) continue;
    const ageDays = (now - Date.parse(r.date_added)) / DAY;

    const d = Math.min(daysSince ?? NEVER_SPUN_DAYS, NEVER_SPUN_DAYS);
    let weight = 1 + d / 120; // 14 days ≈ 1.1, 4 months = 2, a year+ ≈ 4
    let reason = daysSince === null ? 'Never spun' : `Last spun ${describeAgo(daysSince)}`;
    if (ageDays <= NEW_DAYS) {
      weight *= NEW_BOOST;
      reason = `New arrival · ${reason.toLowerCase()}`;
    }
    out.push({
      release_id: r.release_id,
      title: r.title,
      artist: r.artist,
      year: r.year,
      genres,
      styles,
      date_added: r.date_added,
      last_spun: r.last_spun,
      weight,
      reason,
    });
  }
  return out;
}

function describeAgo(days: number) {
  if (days < 60) return `${Math.round(days)} days ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

export function weightedPick<T extends { weight: number }>(pool: T[], rand = Math.random): T | null {
  const total = pool.reduce((s, c) => s + c.weight, 0);
  if (!pool.length || total <= 0) return null;
  let x = rand() * total;
  for (const c of pool) {
    x -= c.weight;
    if (x <= 0) return c;
  }
  return pool[pool.length - 1];
}

export function pick(db: DB, filters: SpinFilters, nowPlaying: NowPlayingRef[], exclude: number[] = []) {
  let pool = candidates(db, filters, nowPlaying, exclude);
  // If "shuffle again" has used up the filtered pool, start over rather than come back empty.
  if (!pool.length && exclude.length) pool = candidates(db, filters, nowPlaying, []);
  const choice = weightedPick(pool);
  if (!choice) return { pick: null, poolSize: 0 };
  return { pick: { ...choice, digital: linkedAlbums(db, choice.release_id) }, poolSize: pool.length };
}

export function logPlay(db: DB, release_id: number, at = new Date().toISOString()) {
  const id = db.prepare(`INSERT INTO plays (release_id, played_at) VALUES (?, ?)`).run(release_id, at).lastInsertRowid;
  return Number(id);
}
