import type { DB } from './db.js';
import { getSettings, type Account } from './settings.js';
import { offersByWant, type Offer } from './sellers/offers.js';

export const TIERS = ['essential', 'high', 'when_ready'] as const;
export type Tier = (typeof TIERS)[number];

interface MarketStats {
  num_for_sale: number;
  lowest_price: { value: number; currency: string } | null;
  blocked_from_sale: boolean;
}

/** Discogs' "ships from" filter, when the user only wants sellers in their own country. */
function shipsFromParam(db: DB): string {
  const s = getSettings(db);
  return s.sellerShipsFrom === 'my_country' && s.country ? `ships_from=${encodeURIComponent(s.country).replace(/%20/g, '+')}&` : '';
}

/** Discogs listings for a release, cheapest first (only the user's country if they chose that). */
export const listingUrl = (db: DB, release_id: number) =>
  `https://www.discogs.com/sell/release/${release_id}?${shipsFromParam(db)}sort=price%2Casc`;

/** Every want-list release for sale on Discogs, cheapest first. */
export const shopWantsUrl = (db: DB) => `https://www.discogs.com/sell/mywants?${shipsFromParam(db)}sort=price%2Casc`;

export interface NewAlert {
  id: number;
  release_id: number;
  artist: string;
  title: string;
  price: number;
  ceiling: number;
  currency: string;
  num_for_sale: number;
  /** Cheapest curated-seller copy (exact pressing preferred), when one is known. */
  curated?: Pick<Offer, 'seller' | 'seller_name' | 'tier' | 'local' | 'exact' | 'price' | 'landed' | 'condition' | 'uri'> | null;
}

/** The best curated offer for a want, trimmed for alerts. */
export function curatedFor(db: DB, release_id: number): NewAlert['curated'] {
  const b = offersByWant(db, release_id).get(release_id)?.best;
  if (!b) return null;
  const { seller, seller_name, tier, local, exact, price, landed, condition, uri } = b;
  return { seller, seller_name, tier, local, exact, price, landed, condition, uri };
}

/**
 * Should this check raise an alert? Yes when the lowest price is at or under the
 * ceiling and either nothing has been alerted at this ceiling yet, or the price
 * has dropped below the last alerted price. A copy sitting under the ceiling
 * therefore alerts once, not every six hours.
 */
export function shouldAlert(
  lowest: number | null,
  ceiling: number | null,
  lastAlert: { price: number; ceiling: number } | undefined,
): boolean {
  if (lowest === null || ceiling === null || lowest > ceiling) return false;
  if (!lastAlert || lastAlert.ceiling !== ceiling) return true;
  return lowest < lastAlert.price;
}

/** Check one release, store the result, and return an alert if one is due. */
export async function checkRelease(acct: Account, release_id: number): Promise<NewAlert | null> {
  const { db } = acct;
  const { currency: wanted } = getSettings(db);
  const s = await acct.discogs.get<MarketStats>(`/marketplace/stats/${release_id}`, { curr_abbr: wanted });
  const now = new Date().toISOString();
  const lowest = s.lowest_price?.value ?? null;
  const currency = s.lowest_price?.currency ?? wanted;
  db.prepare(
    `INSERT INTO price_checks (release_id, checked_at, lowest, currency, num_for_sale, blocked) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(release_id, now, lowest, currency, s.num_for_sale ?? 0, s.blocked_from_sale ? 1 : 0);

  const set = db.prepare(`SELECT ceiling, ceiling_currency FROM want_settings WHERE release_id=?`).get(release_id) as
    | { ceiling: number | null; ceiling_currency: string | null }
    | undefined;
  // A ceiling set in another currency is never compared with these prices.
  const ceiling = set?.ceiling != null && (set.ceiling_currency ?? currency) === currency ? set.ceiling : null;
  const last = db
    .prepare(`SELECT price, ceiling FROM price_alerts WHERE release_id=? ORDER BY id DESC LIMIT 1`)
    .get(release_id) as { price: number; ceiling: number } | undefined;
  if (!shouldAlert(lowest, ceiling, last)) return null;

  const id = Number(
    db
      .prepare(
        `INSERT INTO price_alerts (release_id, created_at, price, ceiling, currency, num_for_sale) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(release_id, now, lowest, ceiling, currency, s.num_for_sale).lastInsertRowid,
  );
  const r = db.prepare(`SELECT artist, title FROM releases WHERE release_id=?`).get(release_id) as { artist: string; title: string };
  return {
    id, release_id, ...r, price: lowest!, ceiling: ceiling!, currency, num_for_sale: s.num_for_sale,
    curated: curatedFor(db, release_id),
  };
}

const money = (v: number, currency: string) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(v);

/** Push one alert through ntfy.sh. Records success or the error on the alert row. */
export async function pushAlert(db: DB, a: NewAlert): Promise<void> {
  const topic = getSettings(db).ntfyTopic;
  if (!topic) {
    db.prepare(`UPDATE price_alerts SET push_error='NTFY_TOPIC not set' WHERE id=?`).run(a.id);
    return;
  }
  try {
    // JSON publishing (not headers), so titles can hold any Unicode: "–", 山下達郎, Café.
    const c = a.curated;
    const curatedLine = c
      ? `\nCurated: ${c.seller_name || c.seller}${c.local ? ' (local)' : ''} ${money(c.landed, a.currency)} delivered` +
        `${c.exact ? '' : ', other pressing'}${c.condition ? `, ${c.condition}` : ''}.`
      : '';
    const res = await fetch('https://ntfy.sh/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        topic,
        title: `${a.artist} – ${a.title}`,
        message: `${money(a.price, a.currency)} lowest (ceiling ${money(a.ceiling, a.currency)}), ${a.num_for_sale} for sale.${curatedLine} Tap to open the listings.`,
        click: listingUrl(db, a.release_id),
        actions: c?.uri ? [{ action: 'view', label: `Open ${c.seller}`, url: c.uri }] : undefined,
        tags: ['cd', 'moneybag'],
        priority: 4,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`ntfy ${res.status} ${await res.text().catch(() => '')}`.trim());
    db.prepare(`UPDATE price_alerts SET pushed_at=?, push_error=NULL WHERE id=?`).run(new Date().toISOString(), a.id);
  } catch (err) {
    db.prepare(`UPDATE price_alerts SET push_error=? WHERE id=?`).run(err instanceof Error ? err.message : String(err), a.id);
  }
}

let running: Promise<{ checked: number; alerts: NewAlert[]; seconds: number }> | null = null;
export const isSweeping = () => running !== null;

/**
 * Check every want-list release. All calls go through the shared Discogs queue
 * (>=1.05 s apart), so a sweep stays under 60 requests a minute even if a
 * collection sync runs at the same time.
 */
export function sweep(acct: Account, log: (m: string) => void, onAlert: (a: NewAlert) => void = () => {}) {
  if (running) return running;
  const { db } = acct;
  running = (async () => {
    const started = Date.now();
    const runId = Number(
      db.prepare(`INSERT INTO sync_runs (kind, started_at, status) VALUES ('prices', ?, 'running')`).run(new Date().toISOString()).lastInsertRowid,
    );
    const ids = db
      .prepare(
        `SELECT w.release_id FROM want_items w LEFT JOIN want_settings s USING (release_id)
         ORDER BY s.ceiling IS NULL, CASE s.tier WHEN 'essential' THEN 0 WHEN 'high' THEN 1 WHEN 'when_ready' THEN 2 ELSE 3 END`,
      )
      .pluck()
      .all() as number[];
    const alerts: NewAlert[] = [];
    let checked = 0;
    let error: string | null = null;
    try {
      for (const id of ids) {
        const a = await checkRelease(acct, id);
        checked++;
        if (a) {
          alerts.push(a);
          log(`[prices] ALERT ${a.artist} – ${a.title}: ${a.price} <= ${a.ceiling}`);
          await pushAlert(db, a);
          onAlert(a);
        }
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      log(`[prices] sweep stopped: ${error}`);
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    db.prepare(`UPDATE sync_runs SET finished_at=?, status=?, items=?, remote_total=?, added=?, error=? WHERE id=?`).run(
      new Date().toISOString(),
      error ? 'error' : 'ok',
      checked,
      ids.length,
      alerts.length,
      error,
      runId,
    );
    log(`[prices] checked ${checked}/${ids.length} want-list releases in ${seconds}s, ${alerts.length} alert(s)`);
    return { checked, alerts, seconds };
  })().finally(() => (running = null));
  return running;
}
