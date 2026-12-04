import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DB } from '../db.js';
import { DiscogsError } from '../discogs/client.js';
import { readSetting, writeSetting, type Account } from '../settings.js';
import type { Shipping } from './landed.js';

export const SELLER_TIERS = ['go_to', 'local', 'specialist', 'excluded'] as const;
export type SellerTier = (typeof SELLER_TIERS)[number];

/** Discogs caps other users' inventories at 100 pages of 100. Bigger shops are searched per want. */
export const FULL_SYNC_MAX = 10_000;

interface SeedSeller {
  username: string;
  display_name?: string;
  tier: string;
  rank?: number;
  role?: string;
  specialty?: string;
  location?: string;
  local?: boolean;
  vinyl_listed?: number | null;
  rating_pct?: number | null;
  rating_count?: number | null;
  stock_profile?: string;
  shipping?: Shipping;
  genres?: Record<string, number> | null;
  styles_of_interest?: Record<string, number>;
  best_for?: string[];
  caveats?: string[];
}
interface Seed {
  snapshot_date?: string;
  sellers: SeedSeller[];
  excluded?: { username: string; reason: string }[];
}

/** seed/sellers.json at the repo root, found from either server/ (tsx) or dist/server/ (built). */
export function findSeedFile(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const f = path.join(dir, 'seed', 'sellers.json');
    if (fs.existsSync(f)) return f;
    dir = path.dirname(dir);
  }
  return null;
}

/**
 * Load the default sellers once per install. A flag records that it happened, so
 * edits are never overwritten and sellers the user removed (even all of them)
 * never come back on a restart or upgrade.
 */
export function importSeedIfEmpty(db: DB, file = findSeedFile(), log: (m: string) => void = () => {}): number {
  if (readSetting(db, 'sellers_seeded')) return 0;
  if ((db.prepare(`SELECT COUNT(*) FROM sellers`).pluck().get() as number) > 0) {
    writeSetting(db, 'sellers_seeded', 1);
    return 0;
  }
  if (!file) {
    log('[sellers] no seed/sellers.json found; starting with an empty registry');
    return 0;
  }
  const seed = JSON.parse(fs.readFileSync(file, 'utf8')) as Seed;
  const now = new Date().toISOString();
  const ins = db.prepare(
    `INSERT INTO sellers (username, display_name, tier, rank, role, specialty, location, local, stock_profile,
       shipping_json, genres_json, styles_json, best_for_json, caveats_json, excluded_reason,
       seed_vinyl_listed, seed_date, rating_pct, rating_count, created_at, updated_at)
     VALUES (@username, @display_name, @tier, @rank, @role, @specialty, @location, @local, @stock_profile,
       @shipping_json, @genres_json, @styles_json, @best_for_json, @caveats_json, @excluded_reason,
       @seed_vinyl_listed, @seed_date, @rating_pct, @rating_count, @now, @now)
     ON CONFLICT(username) DO NOTHING`,
  );
  let n = 0;
  db.transaction(() => {
    for (const s of seed.sellers) {
      if (!SELLER_TIERS.includes(s.tier as SellerTier)) throw new Error(`Seed: unknown tier "${s.tier}" for ${s.username}`);
      n += ins.run({
        username: s.username,
        display_name: s.display_name ?? null,
        tier: s.tier,
        rank: s.rank ?? null,
        role: s.role ?? null,
        specialty: s.specialty ?? null,
        location: s.location ?? null,
        local: s.local ? 1 : 0,
        stock_profile: s.stock_profile ?? null,
        shipping_json: JSON.stringify(s.shipping ?? {}),
        genres_json: s.genres ? JSON.stringify(s.genres) : null,
        styles_json: s.styles_of_interest ? JSON.stringify(s.styles_of_interest) : null,
        best_for_json: JSON.stringify(s.best_for ?? []),
        caveats_json: JSON.stringify(s.caveats ?? []),
        excluded_reason: null,
        seed_vinyl_listed: s.vinyl_listed ?? null,
        seed_date: seed.snapshot_date ?? null,
        rating_pct: s.rating_pct ?? null,
        rating_count: s.rating_count ?? null,
        now,
      }).changes;
    }
    for (const x of seed.excluded ?? []) {
      n += ins.run({
        username: x.username, display_name: null, tier: 'excluded', rank: null, role: null, specialty: null,
        location: null, local: 0, stock_profile: null, shipping_json: '{}', genres_json: null, styles_json: null,
        best_for_json: '[]', caveats_json: '[]', excluded_reason: x.reason, seed_vinyl_listed: null,
        seed_date: seed.snapshot_date ?? null, rating_pct: null, rating_count: null, now,
      }).changes;
    }
  })();
  if (n > 0) writeSetting(db, 'sellers_seeded', 1);
  log(`[sellers] imported ${n} sellers from ${path.basename(file)}`);
  return n;
}

export interface SellerRow {
  username: string;
  display_name: string | null;
  tier: SellerTier;
  rank: number | null;
  role: string | null;
  specialty: string | null;
  location: string | null;
  local: number;
  stock_profile: string | null;
  shipping_json: string;
  genres_json: string | null;
  styles_json: string | null;
  best_for_json: string;
  caveats_json: string;
  notes: string | null;
  excluded_reason: string | null;
  seed_vinyl_listed: number | null;
  seed_date: string | null;
  discogs_location: string | null;
  rating_pct: number | null;
  rating_count: number | null;
  num_for_sale: number | null;
  synced_at: string | null;
  sync_error: string | null;
  inventory_mode: string | null;
  inventory_synced_at: string | null;
  inventory_error: string | null;
}

export function shapeSeller(r: SellerRow) {
  const { shipping_json, genres_json, styles_json, best_for_json, caveats_json, ...rest } = r;
  return {
    ...rest,
    local: !!r.local,
    shipping: JSON.parse(shipping_json) as Shipping,
    genres: genres_json ? (JSON.parse(genres_json) as Record<string, number>) : null,
    styles: styles_json ? (JSON.parse(styles_json) as Record<string, number>) : null,
    best_for: JSON.parse(best_for_json) as string[],
    caveats: JSON.parse(caveats_json) as string[],
    storefront: `https://www.discogs.com/seller/${encodeURIComponent(r.username)}/profile`,
  };
}
export type Seller = ReturnType<typeof shapeSeller>;

export function getSeller(db: DB, username: string): Seller | null {
  const r = db.prepare(`SELECT * FROM sellers WHERE username = ?`).get(username) as SellerRow | undefined;
  return r ? shapeSeller(r) : null;
}

export function listSellers(db: DB, includeExcluded = true): Seller[] {
  const rows = db
    .prepare(
      `SELECT * FROM sellers ${includeExcluded ? '' : `WHERE tier <> 'excluded'`}
       ORDER BY CASE tier WHEN 'go_to' THEN 0 WHEN 'local' THEN 1 WHEN 'specialist' THEN 2 ELSE 3 END,
                rank IS NULL, rank, username COLLATE NOCASE`,
    )
    .all() as SellerRow[];
  return rows.map(shapeSeller);
}

const SHIPPING_MODELS = new Set(['flat_unlimited', 'per_order', 'per_item']);
const money = (v: unknown, field: string): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(n) || n < 0) throw new Error(`${field} must be an amount of 0 or more`);
  return n;
};
const lines = (v: unknown, field: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`${field} must be a list of text lines`);
  return v.map((x) => x.trim()).filter(Boolean);
};

export interface SellerPatch {
  display_name?: string | null;
  tier?: string;
  rank?: number | null;
  location?: string | null;
  local?: boolean;
  specialty?: string | null;
  stock_profile?: string | null;
  notes?: string | null;
  excluded_reason?: string | null;
  best_for?: string[];
  caveats?: string[];
  shipping?: Shipping;
}

/** Validate and apply an edit. Throws an Error with a user-facing message. */
export function updateSeller(db: DB, username: string, p: SellerPatch): Seller {
  const cur = getSeller(db, username);
  if (!cur) throw new Error(`${username} is not in the registry`);
  const set: Record<string, unknown> = {};
  const text = (k: keyof SellerPatch) => {
    if (k in p) set[k] = typeof p[k] === 'string' ? (p[k] as string).trim() || null : null;
  };
  (['display_name', 'location', 'specialty', 'stock_profile', 'notes', 'excluded_reason'] as const).forEach(text);
  if ('tier' in p) {
    if (!SELLER_TIERS.includes(p.tier as SellerTier)) throw new Error(`Tier must be one of ${SELLER_TIERS.join(', ')}`);
    set.tier = p.tier;
  }
  if ('rank' in p) {
    const r = p.rank == null ? null : Number(p.rank);
    if (r !== null && (!Number.isInteger(r) || r < 1)) throw new Error('Rank must be a whole number from 1');
    set.rank = r;
  }
  if ('local' in p) set.local = p.local ? 1 : 0;
  if ('best_for' in p) set.best_for_json = JSON.stringify(lines(p.best_for, 'Best for'));
  if ('caveats' in p) set.caveats_json = JSON.stringify(lines(p.caveats, 'Caveats'));
  if ('shipping' in p) {
    const s = p.shipping ?? {};
    if (s.model != null && !SHIPPING_MODELS.has(String(s.model))) {
      throw new Error('Shipping model must be flat_unlimited, per_order or per_item');
    }
    // Keep any extra curated keys (e.g. us_range_usd), replace the editable ones.
    set.shipping_json = JSON.stringify({
      ...cur.shipping,
      model: s.model ?? cur.shipping.model ?? null,
      us_flat_usd: 'us_flat_usd' in s ? money(s.us_flat_usd, 'Flat shipping') : (cur.shipping.us_flat_usd ?? null),
      us_first_item_usd: 'us_first_item_usd' in s ? money(s.us_first_item_usd, 'First item') : (cur.shipping.us_first_item_usd ?? null),
      additional_item_usd:
        'additional_item_usd' in s ? money(s.additional_item_usd, 'Additional item') : (cur.shipping.additional_item_usd ?? null),
      free_over_usd: 'free_over_usd' in s ? money(s.free_over_usd, 'Free shipping over') : (cur.shipping.free_over_usd ?? null),
    });
  }
  const keys = Object.keys(set);
  if (keys.length) {
    db.prepare(`UPDATE sellers SET ${keys.map((k) => `${k}=@${k}`).join(', ')}, updated_at=@now WHERE username=@username`).run({
      ...set,
      now: new Date().toISOString(),
      username,
    });
  }
  return getSeller(db, username)!;
}

interface DiscogsUser {
  username: string;
  name?: string;
  location?: string;
  seller_rating?: number | null;
  seller_num_ratings?: number | null;
  num_for_sale?: number | null;
}

/** Add a seller by Discogs username, checking it exists first. */
export async function addSeller(acct: Account, username: string, tier: string): Promise<Seller> {
  const { db } = acct;
  const name = username.trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) throw new Error('That does not look like a Discogs username');
  if (!SELLER_TIERS.includes(tier as SellerTier)) throw new Error(`Tier must be one of ${SELLER_TIERS.join(', ')}`);
  if (getSeller(db, name)) throw new Error(`${name} is already in the registry`);
  let u: DiscogsUser;
  try {
    u = await acct.discogs.get<DiscogsUser>(`/users/${encodeURIComponent(name)}`);
  } catch (e) {
    if (e instanceof DiscogsError && e.status === 404) throw new Error(`No Discogs user called ${name}`);
    throw e;
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO sellers (username, display_name, tier, location, shipping_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, '{}', ?, ?)`,
  ).run(u.username, u.name || null, tier, u.location || null, now, now);
  applyProfile(db, u.username, u);
  return getSeller(db, u.username)!;
}

export function removeSeller(db: DB, username: string): boolean {
  return db.prepare(`DELETE FROM sellers WHERE username = ?`).run(username).changes > 0;
}

function applyProfile(db: DB, username: string, u: DiscogsUser) {
  const n = u.num_for_sale ?? null;
  db.prepare(
    `UPDATE sellers SET discogs_location=?, rating_pct=?, rating_count=?, num_for_sale=?, inventory_mode=?,
       synced_at=?, sync_error=NULL WHERE username=?`,
  ).run(
    u.location || null,
    u.seller_rating ?? null,
    u.seller_num_ratings ?? null,
    n,
    n == null ? null : n <= FULL_SYNC_MAX ? 'full' : 'search',
    new Date().toISOString(),
    username,
  );
}

/** Refresh one seller's live stats. Errors are recorded on the row, not thrown. */
export async function refreshProfile(acct: Account, username: string): Promise<boolean> {
  const { db } = acct;
  try {
    applyProfile(db, username, await acct.discogs.get<DiscogsUser>(`/users/${encodeURIComponent(username)}`));
    return true;
  } catch (e) {
    db.prepare(`UPDATE sellers SET sync_error=?, synced_at=? WHERE username=?`).run(
      e instanceof Error ? e.message : String(e),
      new Date().toISOString(),
      username,
    );
    return false;
  }
}
