import type { DB } from '../db.js';
import { cleanArtistName } from '../discogs/sync.js';
import { hiResHint, normArtist, normalize, scorePair, titleVariants } from './normalize.js';

export const AUTO = 0.9;
export const REVIEW = 0.75;
const MAX_PENDING_PER_RELEASE = 3;

interface ReleaseRow {
  release_id: number;
  title: string;
  artist: string;
  artists_json: string;
}

export function releaseVariants(r: ReleaseRow) {
  const artists = new Set<string>([normArtist(r.artist)]);
  for (const a of JSON.parse(r.artists_json) as { name: string; anv?: string }[]) {
    artists.add(normArtist(cleanArtistName(a.name)));
    if (a.anv) artists.add(normArtist(a.anv));
    // "山下達郎 = Tatsuro Yamashita" style names
    for (const part of a.name.split(/\s+=\s+/)) artists.add(normArtist(cleanArtistName(part)));
  }
  const arts = [...artists].filter(Boolean);
  const titles = titleVariants(r.title);
  // "The Allman Brothers Band At Fillmore East" -> also try "At Fillmore East"
  for (const t of [...titles]) for (const a of arts) if (t.startsWith(a + ' ')) titles.push(t.slice(a.length + 1));
  return { titles, artists: arts };
}

/**
 * Score every collection release against every Roon album and record links.
 * Decisions (accepted / rejected / manual) are never touched.
 */
export function runMatcher(db: DB, log: (m: string) => void = () => {}) {
  const releases = db
    .prepare(
      `SELECT DISTINCT r.release_id, r.title, r.artist, r.artists_json
       FROM releases r JOIN collection_items c USING (release_id)`,
    )
    .all() as ReleaseRow[];
  const albums = db
    .prepare(`SELECT id, title, artist, norm_title, norm_artist FROM roon_albums WHERE missing = 0`)
    .all() as { id: number; title: string; artist: string; norm_title: string; norm_artist: string }[];

  const existing = db.prepare(`SELECT roon_album_id, status FROM album_links WHERE release_id = ?`);
  const insert = db.prepare(
    `INSERT INTO album_links (release_id, roon_album_id, score, status, preferred, created_at)
     VALUES (?, ?, ?, ?, 0, ?)
     ON CONFLICT(release_id, roon_album_id) DO UPDATE SET score = excluded.score,
       status = CASE WHEN album_links.status IN ('auto','pending') THEN excluded.status ELSE album_links.status END`,
  );
  // A pending/auto link whose album no longer scores well enough is dropped.
  const dropStale = db.prepare(
    `DELETE FROM album_links WHERE release_id = ? AND status IN ('auto','pending') AND roon_album_id NOT IN (SELECT value FROM json_each(?))`,
  );

  const now = new Date().toISOString();
  const stats = { releases: releases.length, albums: albums.length, auto: 0, pending: 0, unmatched: 0 };

  db.transaction(() => {
    for (const r of releases) {
      const v = releaseVariants(r);
      const scored = albums
        .map((a) => ({ a, score: scorePair(v, { title: a.norm_title, artist: a.norm_artist, rawArtist: a.artist }) }))
        .filter((x) => x.score >= REVIEW)
        .sort((x, y) => y.score - x.score);

      const decided = new Map(
        (existing.all(r.release_id) as { roon_album_id: number; status: string }[]).map((e) => [e.roon_album_id, e.status]),
      );
      const hasConfirmed = [...decided.values()].some((s) => s === 'accepted' || s === 'manual');
      const autos = scored.filter((x) => x.score >= AUTO);
      const keep: number[] = [];

      for (const { a, score } of autos) {
        insert.run(r.release_id, a.id, score, 'auto', now);
        keep.push(a.id);
      }
      // Only ask about weaker candidates when nothing is linked yet.
      if (!autos.length && !hasConfirmed) {
        for (const { a, score } of scored.filter((x) => x.score < AUTO).slice(0, MAX_PENDING_PER_RELEASE)) {
          if (decided.get(a.id) === 'rejected') continue;
          insert.run(r.release_id, a.id, score, 'pending', now);
          keep.push(a.id);
        }
      }
      dropStale.run(r.release_id, JSON.stringify(keep));

      if (autos.length || hasConfirmed) stats.auto++;
      else if (keep.length) stats.pending++;
      else stats.unmatched++;
    }
  })();
  log(
    `[match] ${stats.releases} releases vs ${stats.albums} Roon albums: ${stats.auto} linked, ${stats.pending} to review, ${stats.unmatched} no digital copy`,
  );
  return stats;
}

export interface LinkedAlbum {
  roon_album_id: number;
  title: string;
  artist: string;
  image_key: string;
  status: string;
  score: number;
  preferred: number;
}

/** Linked, present Roon albums for a release, best copy first. */
export function linkedAlbums(db: DB, release_id: number): LinkedAlbum[] {
  const rows = db
    .prepare(
      `SELECT l.roon_album_id, a.title, a.artist, a.image_key, l.status, l.score, l.preferred
       FROM album_links l JOIN roon_albums a ON a.id = l.roon_album_id
       WHERE l.release_id = ? AND l.status IN ('auto','accepted','manual') AND a.missing = 0`,
    )
    .all(release_id) as LinkedAlbum[];
  return rows.sort(
    (x, y) => y.preferred - x.preferred || hiResHint(y.title) - hiResHint(x.title) || y.score - x.score,
  );
}

export function normalizeForSearch(s: string) {
  return normalize(s);
}
