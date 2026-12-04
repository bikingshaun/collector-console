import type { DB } from '../db.js';
import type { Pagination } from '../discogs/client.js';
import { getSettings, type Account, type SellerShipsFrom } from '../settings.js';
import { cleanArtistName } from '../discogs/sync.js';
import { releaseVariants } from '../match/variants.js';
import { normArtist, normTitle, scorePair, stripEdition } from '../match/normalize.js';
import { listSellers, refreshProfile, type Seller } from './registry.js';

/** Title + artist score at which another pressing counts as the same album. */
export const ALBUM_MATCH = 0.9;
/** Discogs refuses pages above 100 for other users' inventories. */
const MAX_PAGES = 100;

export interface InventoryListing {
  id: number;
  status?: string;
  condition?: string;
  sleeve_condition?: string;
  comments?: string;
  ships_from?: string;
  posted?: string;
  uri?: string;
  price: { value: number; currency: string };
  shipping_price?: { value: number; currency: string } | null;
  release: {
    id: number;
    description?: string;
    format?: string;
    year?: number;
    artist?: string;
    title?: string;
    thumbnail?: string;
  };
}

export interface WantKey {
  release_id: number;
  titles: string[];
  artists: string[];
  tokens: Set<string>;
  /** The want is a single or EP (so only singles/EPs count as other pressings of it). */
  single: boolean;
}

/** "LP, Album", "2xLP", '12"', '7"', "Vinyl": yes. "CD, Album", "Cass": no. */
export function isVinyl(format: string | undefined): boolean {
  if (!format) return false;
  if (/^\s*(CD|CDr|Cass|DVD|Blu-ray|SACD|File|Minidisc|8-Track)\b/i.test(format)) return false;
  return /(\b\d*x?LP\b|\d+"|\bVinyl\b|\bLathe\b)/i.test(format);
}

/** "7\", Single, Promo", "12\", Maxi", "EP": a single or EP, not an album. */
export function isSingleFormat(format: string | null | undefined): boolean {
  return /\b(Single|Maxi|EP|Mini-Album)\b/i.test(format ?? '');
}

/** Listing artist as Discogs writes it in inventory: "Tatsuro Yamashita*", "Rush (2)", "A & B". */
const listingArtist = (s: string) => cleanArtistName(s.replace(/\*/g, '').trim());

export function wantKeys(db: DB): WantKey[] {
  const rows = db
    .prepare(
      `SELECT r.release_id, r.title, r.artist, r.artists_json, r.format_notes
       FROM want_items w JOIN releases r USING (release_id)`,
    )
    .all() as { release_id: number; title: string; artist: string; artists_json: string; format_notes: string | null }[];
  return rows.map((r) => {
    const v = releaseVariants(r);
    return {
      release_id: r.release_id,
      ...v,
      tokens: new Set(v.titles.flatMap((t) => t.split(' '))),
      single: isSingleFormat(r.format_notes),
    };
  });
}

export interface Match {
  want_release_id: number;
  exact: boolean;
  score: number;
}

export interface MatchOptions {
  shipsFrom: SellerShipsFrom;
  /** The user's country, in Discogs' spelling ("United States", "United Kingdom"). */
  country: string | null;
}

/**
 * Does this listing ship to the user? From their own country, yes. From abroad,
 * only if Discogs quoted shipping to the user's address (it gives no quote when
 * the seller doesn't ship there). With "my_country", foreign listings never count.
 */
export function shipsToUser(l: InventoryListing, o: MatchOptions): boolean {
  const domestic = !!o.country && l.ships_from === o.country;
  if (domestic) return true;
  if (o.shipsFrom === 'my_country' && o.country) return false;
  return l.shipping_price != null;
}

/**
 * Which wants does this listing satisfy? The exact pressing (same release id),
 * or another pressing of the same album (title and artist score >= 0.9).
 * Only vinyl, for sale, and shipping to the user.
 */
export function matchListing(l: InventoryListing, wants: WantKey[], o: MatchOptions): Match[] {
  if (l.status && l.status !== 'For Sale') return [];
  if (!shipsToUser(l, o)) return [];
  if (!isVinyl(l.release.format)) return [];
  const out: Match[] = [];
  const title = normTitle(l.release.title ?? '');
  const rawArtist = listingArtist(l.release.artist ?? '');
  const artist = normArtist(rawArtist);
  const words = title.split(' ');
  const single = isSingleFormat(l.release.format);
  for (const w of wants) {
    if (w.release_id === l.release.id) {
      out.push({ want_release_id: w.release_id, exact: true, score: 1 });
      continue;
    }
    if (single !== w.single) continue; // a 7" single of the title track is not the album
    if (!words.some((t) => w.tokens.has(t))) continue; // cheap pre-filter
    const score = scorePair(w, { title, artist, rawArtist });
    if (score >= ALBUM_MATCH) out.push({ want_release_id: w.release_id, exact: false, score: Math.round(score * 1000) / 1000 });
  }
  return out;
}

/** Text for the inventory search box: "Rush Moving Pictures". */
export function searchQuery(artist: string, title: string): string {
  const t = stripEdition(title.split(/\s+=\s+/)[0]);
  const a = listingArtist(artist.split(/\s+=\s+/)[0]);
  const parts = /^various( artists)?$/i.test(a) ? [t] : [a, t];
  return parts
    .join(' ')
    .replace(/[()[\]"*:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function upsert(db: DB, seller: string, l: InventoryListing, m: Match, now: string, currency: string, rate: number) {
  db.prepare(
    `INSERT INTO seller_listings (listing_id, want_release_id, seller, release_id, exact, score, description, format, year,
       condition, sleeve_condition, comments, price, currency, shipping, ships_from, posted, uri, thumb, first_seen, last_seen,
       orig_price, orig_currency, orig_shipping)
     VALUES (@listing_id, @want_release_id, @seller, @release_id, @exact, @score, @description, @format, @year,
       @condition, @sleeve_condition, @comments, @price, @currency, @shipping, @ships_from, @posted, @uri, @thumb, @now, @now,
       @orig_price, @orig_currency, @orig_shipping)
     ON CONFLICT(listing_id, want_release_id) DO UPDATE SET
       exact=excluded.exact, score=excluded.score, description=excluded.description, format=excluded.format,
       condition=excluded.condition, sleeve_condition=excluded.sleeve_condition, comments=excluded.comments,
       price=excluded.price, currency=excluded.currency, shipping=excluded.shipping, ships_from=excluded.ships_from,
       posted=excluded.posted, uri=excluded.uri, thumb=excluded.thumb, last_seen=excluded.last_seen,
       orig_price=excluded.orig_price, orig_currency=excluded.orig_currency, orig_shipping=excluded.orig_shipping`,
  ).run({
    listing_id: l.id,
    want_release_id: m.want_release_id,
    seller,
    release_id: l.release.id,
    exact: m.exact ? 1 : 0,
    score: m.score,
    description: l.release.description ?? `${l.release.artist ?? ''} - ${l.release.title ?? ''}`,
    format: l.release.format ?? null,
    year: l.release.year || null,
    condition: l.condition ?? null,
    sleeve_condition: l.sleeve_condition ?? null,
    comments: l.comments ? l.comments.slice(0, 500) : null,
    price: round2(l.price.value * rate),
    currency,
    shipping: l.shipping_price ? round2(l.shipping_price.value * rate) : null,
    orig_price: l.price.value,
    orig_currency: l.price.currency,
    orig_shipping: l.shipping_price?.value ?? null,
    ships_from: l.ships_from ?? null,
    posted: l.posted ?? null,
    uri: l.uri ?? null,
    thumb: l.release.thumbnail ?? null,
    now,
  });
}

type InventoryPage = { pagination: Pagination; listings: InventoryListing[] };
const inventoryPath = (u: string) => `/users/${encodeURIComponent(u)}/inventory`;

export interface SellerSyncResult {
  seller: string;
  mode: 'full' | 'search';
  requests: number;
  scanned: number;
  matches: number;
  error: string | null;
}

/** What a seller refresh needs to know about the user; shared by every seller in one run. */
export interface InventoryContext {
  currency: string;
  match: MatchOptions;
  /** Exchange rates into the user's currency, learnt from Discogs during this run. */
  rates: Map<string, number>;
}

export function inventoryContext(acct: Account): InventoryContext {
  const s = getSettings(acct.db);
  return { currency: s.currency, match: { shipsFrom: s.sellerShipsFrom, country: s.country }, rates: new Map() };
}

/**
 * Rate from this listing's currency into the user's. Discogs converts a single
 * listing on request (not a whole inventory), so one listing per currency is
 * asked for and its rate reused for the rest of the run. null if it can't be had.
 */
async function rateFor(acct: Account, ctx: InventoryContext, l: InventoryListing, r: SellerSyncResult): Promise<number | null> {
  const cur = l.price.currency;
  if (cur === ctx.currency) return 1;
  const known = ctx.rates.get(cur);
  if (known) return known;
  try {
    r.requests++;
    const one = await acct.discogs.get<{ price?: { value: number; currency: string } }>(`/marketplace/listings/${l.id}`, {
      curr_abbr: ctx.currency,
    });
    if (one.price?.currency === ctx.currency && l.price.value > 0) {
      const rate = one.price.value / l.price.value;
      ctx.rates.set(cur, rate);
      return rate;
    }
  } catch {
    // e.g. the listing sold in the meantime; the next listing in this currency tries again.
  }
  return null;
}

/**
 * Match one seller's stock against the want list.
 *  full:   read the whole inventory (sellers with <= 10,000 listings)
 *  search: one inventory search per want (bigger sellers; Discogs caps paging at 100 pages)
 * Matches are stored in the user's currency. Rows from earlier runs that were
 * not seen again are removed, but only after the whole pass succeeds, so a
 * failed run never empties the matches.
 */
export async function syncSellerInventory(
  acct: Account,
  s: Seller,
  wants = wantKeys(acct.db),
  ctx: InventoryContext = inventoryContext(acct),
): Promise<SellerSyncResult> {
  const { db } = acct;
  const started = new Date().toISOString();
  const mode: 'full' | 'search' = s.inventory_mode === 'full' ? 'full' : 'search';
  const r: SellerSyncResult = { seller: s.username, mode, requests: 0, scanned: 0, matches: 0, error: null };

  /** Match a page of listings, convert the matches' prices, store them. */
  const handle = async (listings: InventoryListing[], against: WantKey[]) => {
    const found: { l: InventoryListing; ms: Match[]; rate: number }[] = [];
    for (const l of listings) {
      r.scanned++;
      const ms = matchListing(l, against, ctx.match);
      if (!ms.length) continue;
      const rate = await rateFor(acct, ctx, l, r);
      if (rate !== null) found.push({ l, ms, rate }); // never store a price in the wrong currency
    }
    db.transaction(() => {
      for (const { l, ms, rate } of found) {
        for (const m of ms) upsert(db, s.username, l, m, started, ctx.currency, rate);
        r.matches += ms.length;
      }
    })();
  };

  try {
    if (!wants.length) {
      // Nothing to look for; just clear old matches.
    } else if (mode === 'full') {
      for (let page = 1; page <= MAX_PAGES; page++) {
        const body = await acct.discogs.get<InventoryPage>(inventoryPath(s.username), {
          per_page: 100,
          page,
          sort: 'listed',
          sort_order: 'desc',
        });
        r.requests++;
        await handle(body.listings ?? [], wants);
        if (page >= body.pagination.pages) break;
      }
    } else {
      const meta = db.prepare(`SELECT artist, title FROM releases WHERE release_id=?`);
      for (const w of wants) {
        const rel = meta.get(w.release_id) as { artist: string; title: string };
        const body = await acct.discogs.get<InventoryPage>(inventoryPath(s.username), {
          q: searchQuery(rel.artist, rel.title),
          per_page: 100,
          sort: 'price',
          sort_order: 'asc',
        });
        r.requests++;
        // A search is for one want; only record matches for that want.
        await handle(body.listings ?? [], [w]);
      }
    }
    db.prepare(`DELETE FROM seller_listings WHERE seller=? AND last_seen < ?`).run(s.username, started);
    db.prepare(`UPDATE sellers SET inventory_synced_at=?, inventory_error=NULL WHERE username=?`).run(
      new Date().toISOString(),
      s.username,
    );
  } catch (e) {
    r.error = e instanceof Error ? e.message : String(e);
    db.prepare(`UPDATE sellers SET inventory_error=? WHERE username=?`).run(r.error, s.username);
  }
  return r;
}

let running: Promise<SellerSyncResult[]> | null = null;
let progress: { seller: string; index: number; total: number } | null = null;
export const sellerSyncState = () => ({ running: running !== null, progress });

/**
 * Refresh every curated seller (excluded ones are skipped): live profile stats,
 * then want-list matching. All requests share the Discogs queue with the other
 * syncs, so this stays under the rate limit however long it runs.
 */
export function syncSellers(acct: Account, log: (m: string) => void, only?: string): Promise<SellerSyncResult[]> {
  if (running) return running;
  const { db } = acct;
  running = (async () => {
    const t0 = Date.now();
    const runId = Number(
      db.prepare(`INSERT INTO sync_runs (kind, started_at, status) VALUES ('sellers', ?, 'running')`).run(new Date().toISOString())
        .lastInsertRowid,
    );
    const targets = listSellers(db, false).filter((s) => !only || s.username.toLowerCase() === only.toLowerCase());
    const wants = wantKeys(db);
    const ctx = inventoryContext(acct);
    const results: SellerSyncResult[] = [];
    let error: string | null = null;
    try {
      for (const [i, s0] of targets.entries()) {
        progress = { seller: s0.username, index: i + 1, total: targets.length };
        await refreshProfile(acct, s0.username);
        const s = listSellers(db, false).find((x) => x.username === s0.username)!;
        const res = await syncSellerInventory(acct, s, wants, ctx);
        results.push(res);
        log(
          `[sellers] ${s.username} (${res.mode}): ${res.matches} match(es) from ${res.scanned} listings, ${res.requests} requests` +
            (res.error ? `, error: ${res.error}` : ''),
        );
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      log(`[sellers] run stopped: ${error}`);
    }
    const failed = results.filter((x) => x.error).length;
    db.prepare(`UPDATE sync_runs SET finished_at=?, status=?, items=?, remote_total=?, added=?, error=? WHERE id=?`).run(
      new Date().toISOString(),
      error || (failed && failed === results.length) ? 'error' : 'ok',
      results.length,
      targets.length,
      results.reduce((n, x) => n + x.matches, 0),
      error ?? (failed ? `${failed} seller(s) failed` : null),
      runId,
    );
    log(`[sellers] refreshed ${results.length} seller(s) in ${Math.round((Date.now() - t0) / 1000)}s`);
    return results;
  })().finally(() => {
    running = null;
    progress = null;
  });
  return running;
}
