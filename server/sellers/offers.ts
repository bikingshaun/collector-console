import type { DB } from '../db.js';
import { getSettings } from '../settings.js';
import { compareOffers, landedBasket, landedSingle, type Basket, type Shipping } from './landed.js';

export interface Offer {
  listing_id: number;
  want_release_id: number;
  seller: string;
  seller_name: string | null;
  tier: string;
  local: boolean;
  rating_pct: number | null;
  exact: boolean;
  description: string;
  format: string | null;
  year: number | null;
  condition: string | null;
  sleeve_condition: string | null;
  comments: string | null;
  price: number;
  currency: string;
  shipping: number;
  /** Discogs' raw one-item quote (null when it gave none) */
  shipping_quote: number | null;
  landed: number;
  shipping_estimate: boolean;
  free_shipping: boolean;
  uri: string | null;
  thumb: string | null;
  first_seen: string;
  /** Identical copies (same seller, pressing, price and grades) folded into this one. */
  copies: number;
}

interface Row {
  listing_id: number;
  release_id: number;
  want_release_id: number;
  seller: string;
  display_name: string | null;
  tier: string;
  local: number;
  rating_pct: number | null;
  shipping_json: string;
  exact: number;
  description: string;
  format: string | null;
  year: number | null;
  condition: string | null;
  sleeve_condition: string | null;
  comments: string | null;
  price: number;
  currency: string;
  shipping: number | null;
  uri: string | null;
  thumb: string | null;
  first_seen: string;
}

function loadOffers(db: DB, wantId?: number): Offer[] {
  const rows = db
    .prepare(
      `SELECT sl.*, s.username AS seller, s.display_name, s.tier, s.local, s.rating_pct, s.shipping_json
       FROM seller_listings sl
       JOIN sellers s ON s.username = sl.seller
       JOIN want_items w ON w.release_id = sl.want_release_id
       WHERE s.tier <> 'excluded' AND sl.currency = ? ${wantId ? 'AND sl.want_release_id = ?' : ''}`,
    )
    // Only listings already converted to the user's current currency (a currency
    // change triggers a refresh that converts the rest).
    .all(getSettings(db).currency, ...(wantId ? [wantId] : [])) as Row[];
  // Shops often list several identical sealed copies: show them once, with a count.
  const seen = new Map<string, Offer>();
  const out: Offer[] = [];
  for (const r of rows) {
    const key = [r.want_release_id, r.seller.toLowerCase(), r.release_id, r.price, r.condition, r.sleeve_condition].join('|');
    const dup = seen.get(key);
    if (dup) {
      dup.copies++;
      continue;
    }
    const o = toOffer(r);
    seen.set(key, o);
    out.push(o);
  }
  return out;
}

function toOffer(r: Row): Offer {
  const l = landedSingle(r.price, r.shipping, JSON.parse(r.shipping_json) as Shipping);
  return {
    listing_id: r.listing_id,
    want_release_id: r.want_release_id,
    seller: r.seller,
    seller_name: r.display_name,
    tier: r.tier,
    local: !!r.local,
    rating_pct: r.rating_pct,
    exact: !!r.exact,
    description: r.description,
    format: r.format,
    year: r.year,
    condition: r.condition,
    sleeve_condition: r.sleeve_condition,
    comments: r.comments,
    price: r.price,
    currency: r.currency,
    shipping: l.shipping,
    shipping_quote: r.shipping,
    landed: l.total,
    shipping_estimate: l.estimate,
    free_shipping: l.free,
    uri: r.uri,
    thumb: r.thumb,
    first_seen: r.first_seen,
    copies: 1,
  };
}

export interface WantOffers {
  exact: Offer[];
  other: Offer[];
  /** Cheapest exact pressing, else cheapest other pressing. */
  best: Offer | null;
}

/** Curated-seller offers for every want, ranked by landed cost, then tier (local wins ties), then rating. */
export function offersByWant(db: DB, wantId?: number): Map<number, WantOffers> {
  const out = new Map<number, WantOffers>();
  for (const o of loadOffers(db, wantId).sort(compareOffers)) {
    let w = out.get(o.want_release_id);
    if (!w) out.set(o.want_release_id, (w = { exact: [], other: [], best: null }));
    (o.exact ? w.exact : w.other).push(o);
  }
  for (const w of out.values()) w.best = w.exact[0] ?? w.other[0] ?? null;
  return out;
}

export interface SellerBasket {
  seller: string;
  seller_name: string | null;
  tier: string;
  local: boolean;
  rating_pct: number | null;
  shipping: Shipping;
  /** The cheapest offer for each want this seller can fill (exact pressing preferred). */
  picks: Offer[];
  basket: Basket;
  /** What the same records would cost bought one at a time from this seller. */
  separately: number;
}

/**
 * For each seller, the basket of wants they can fill in one order. Shows where
 * combined shipping (flat rate, free over a threshold) beats buying singly.
 */
export function sellerBaskets(db: DB): SellerBasket[] {
  const sellers = new Map<string, { info: Row; offers: Offer[] }>();
  const info = db.prepare(`SELECT username AS seller, display_name, tier, local, rating_pct, shipping_json FROM sellers`).all() as Row[];
  const byName = new Map(info.map((r) => [r.seller.toLowerCase(), r]));
  for (const o of loadOffers(db)) {
    let s = sellers.get(o.seller);
    if (!s) sellers.set(o.seller, (s = { info: byName.get(o.seller.toLowerCase())!, offers: [] }));
    s.offers.push(o);
  }
  const out: SellerBasket[] = [];
  for (const [seller, { info: i, offers }] of sellers) {
    // One copy per want, exact pressings first, then cheapest. A listing that
    // matches two wants (two pressings of one album on the list) fills only one.
    const filled = new Set<number>();
    const used = new Set<number>();
    const picks: Offer[] = [];
    for (const o of offers.sort((a, b) => Number(b.exact) - Number(a.exact) || a.landed - b.landed)) {
      if (filled.has(o.want_release_id) || used.has(o.listing_id)) continue;
      filled.add(o.want_release_id);
      used.add(o.listing_id);
      picks.push(o);
    }
    picks.sort((a, b) => a.landed - b.landed);
    const ship = JSON.parse(i.shipping_json) as Shipping;
    out.push({
      seller,
      seller_name: i.display_name,
      tier: i.tier,
      local: !!i.local,
      rating_pct: i.rating_pct,
      shipping: ship,
      picks,
      basket: landedBasket(
        picks.map((p) => ({ price: p.price, shipping: p.shipping_quote })),
        ship,
      ),
      separately: Math.round(picks.reduce((s, p) => s + p.landed, 0) * 100) / 100,
    });
  }
  // Most wants filled first; then the cheaper basket.
  return out.sort((a, b) => b.picks.length - a.picks.length || a.basket.total - b.basket.total);
}

export interface SellerStockItem {
  release_id: number;
  artist: string;
  title: string;
  year: number | null;
  cover: string | null;
  tier: string | null;
  /** This seller's copies for this want: exact pressings first, then cheapest delivered. */
  offers: Offer[];
}

/**
 * Everything on the want list that one seller has in stock, with each copy, plus
 * the one-order basket for that seller. Includes excluded sellers' matches only if
 * they have any left from before they were excluded (normally none).
 */
export function sellerStock(db: DB, username: string): { items: SellerStockItem[]; basket: SellerBasket | null } {
  const key = username.toLowerCase();
  const mine = loadOffers(db).filter((o) => o.seller.toLowerCase() === key);
  const meta = db.prepare(
    `SELECT r.release_id, r.artist, r.title, r.year, r.cover_file, r.cover_url, r.thumb_url, s.tier
     FROM releases r LEFT JOIN want_settings s USING (release_id) WHERE r.release_id = ?`,
  );
  const byWant = new Map<number, Offer[]>();
  for (const o of mine) {
    if (!byWant.has(o.want_release_id)) byWant.set(o.want_release_id, []);
    byWant.get(o.want_release_id)!.push(o);
  }
  const TIER: Record<string, number> = { essential: 0, high: 1, when_ready: 2 };
  const items: SellerStockItem[] = [...byWant].map(([id, offers]) => {
    const r = meta.get(id) as any;
    return {
      release_id: id,
      artist: r.artist,
      title: r.title,
      year: r.year || null,
      cover: r.cover_file ? `/covers/${r.cover_file}` : (r.cover_url ?? r.thumb_url ?? null),
      tier: r.tier ?? null,
      offers: offers.sort((a, b) => Number(b.exact) - Number(a.exact) || a.landed - b.landed),
    };
  });
  // Your tiers first (Essential, High, When Ready, none), then exact pressings, then cheapest.
  items.sort(
    (a, b) =>
      (TIER[a.tier ?? ''] ?? 3) - (TIER[b.tier ?? ''] ?? 3) ||
      Number(b.offers[0].exact) - Number(a.offers[0].exact) ||
      a.offers[0].landed - b.offers[0].landed,
  );
  return { items, basket: sellerBaskets(db).find((b) => b.seller.toLowerCase() === key) ?? null };
}
