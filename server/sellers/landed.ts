/**
 * Landed cost: what a record actually costs delivered, given a seller's
 * shipping model. Pure functions, no I/O.
 *
 * Discogs quotes a shipping price for one item to your address on each listing.
 * Seller shipping policies are free text, so how charges combine across several
 * items comes from the curated shipping model (seed/sellers.json, editable in
 * the console):
 *   flat_unlimited  one flat charge however many records (Record Mule)
 *   per_order       first-item charge, then additional_item_usd each (often 0)
 *   per_item        every item pays its own quote (pessimistic; an estimate)
 * Any model can also have free_over_usd: free shipping at or over that subtotal.
 */

export type ShippingModel = 'flat_unlimited' | 'per_order' | 'per_item';

export interface Shipping {
  model?: ShippingModel | string | null;
  us_flat_usd?: number | null;
  us_first_item_usd?: number | null;
  additional_item_usd?: number | null;
  us_range_usd?: [number, number] | null;
  free_over_usd?: number | null;
  [k: string]: unknown;
}

/** Used only when neither Discogs nor the curated model gives a figure. */
export const FALLBACK_SHIPPING_USD = 7;

export const TIER_ORDER: Record<string, number> = { local: 0, go_to: 1, specialist: 2, excluded: 3 };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Shipping for a single item: Discogs' quote first, then the curated figures. */
export function firstItemShipping(quote: number | null | undefined, ship: Shipping): { usd: number; known: boolean } {
  if (quote != null && Number.isFinite(quote)) return { usd: quote, known: true };
  const curated = ship.us_flat_usd ?? ship.us_first_item_usd ?? (ship.us_range_usd ? ship.us_range_usd[1] : null);
  if (curated != null) return { usd: curated, known: true };
  return { usd: FALLBACK_SHIPPING_USD, known: false };
}

export interface Landed {
  price: number;
  shipping: number;
  total: number;
  /** true when shipping came from the fallback, not Discogs or the curated model */
  estimate: boolean;
  free: boolean;
}

/** Cost of buying just this one record from this seller. */
export function landedSingle(price: number, quote: number | null | undefined, ship: Shipping): Landed {
  const free = ship.free_over_usd != null && price >= ship.free_over_usd;
  const s = firstItemShipping(quote, ship);
  const shipping = free ? 0 : s.usd;
  return { price, shipping, total: round2(price + shipping), estimate: !free && !s.known, free };
}

export interface Basket {
  items: number;
  subtotal: number;
  shipping: number;
  total: number;
  estimate: boolean;
  free: boolean;
  /** How much more to spend to reach free shipping, when the seller offers it and it isn't reached. */
  toFree: number | null;
}

/** Cost of buying several records from one seller in one order. */
export function landedBasket(items: { price: number; shipping: number | null }[], ship: Shipping): Basket {
  const subtotal = round2(items.reduce((s, i) => s + i.price, 0));
  const threshold = ship.free_over_usd ?? null;
  const free = threshold != null && subtotal >= threshold;
  let shipping = 0;
  let estimate = false;
  if (items.length && !free) {
    const quotes = items.map((i) => firstItemShipping(i.shipping, ship));
    estimate = quotes.some((q) => !q.known);
    const first = Math.max(...quotes.map((q) => q.usd));
    switch (ship.model) {
      case 'flat_unlimited':
        shipping = first;
        break;
      case 'per_order':
        shipping = first + (items.length - 1) * (ship.additional_item_usd ?? 0);
        break;
      default:
        // per_item, or unknown: every item pays its own quote.
        shipping = quotes.reduce((s, q) => s + q.usd, 0);
        if (items.length > 1) estimate = true;
    }
  }
  shipping = round2(shipping);
  return {
    items: items.length,
    subtotal,
    shipping,
    total: round2(subtotal + shipping),
    estimate,
    free,
    toFree: threshold != null && !free ? round2(threshold - subtotal) : null,
  };
}

export interface Rankable {
  landed: number;
  tier: string;
  rating_pct: number | null;
}

/** Landed cost within this many dollars counts as a tie. */
export const TIE_USD = 0.5;

/** Landed cost, then tier (local wins ties), then seller rating. */
export function compareOffers(a: Rankable, b: Rankable): number {
  if (Math.abs(a.landed - b.landed) > TIE_USD) return a.landed - b.landed;
  const t = (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9);
  if (t) return t;
  const r = (b.rating_pct ?? 0) - (a.rating_pct ?? 0);
  if (r) return r;
  return a.landed - b.landed;
}
