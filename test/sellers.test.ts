// Curated sellers: landed cost, matching, seed import and both inventory sync modes
// against a fake Discogs API (no network, no token needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sellers-'));
process.env.DATA_DIR = tmp;
process.env.DISCOGS_TOKEN = 'test-token';

const { openDb } = await import('../server/db.js');
const { landedSingle, landedBasket, compareOffers } = await import('../server/sellers/landed.js');
const { isVinyl, matchListing, searchQuery, wantKeys, syncSellers, syncSellerInventory } = await import('../server/sellers/inventory.js');
const { getSeller, importSeedIfEmpty, listSellers, updateSeller } = await import('../server/sellers/registry.js');
const SEED_FIXTURE = path.join(import.meta.dirname, 'fixtures', 'sellers.seed.json');
const { offersByWant, sellerBaskets, sellerStock } = await import('../server/sellers/offers.js');
const { openAccount } = await import('../server/settings.js');
const { RequestQueue } = await import('../server/discogs/client.js');

/* ---------- landed cost ---------- */

test('single item: Discogs quote, curated fallback, free-over threshold', () => {
  assert.deepEqual(landedSingle(30, 7.5, { model: 'flat_unlimited', us_flat_usd: 7.5 }), {
    price: 30, shipping: 7.5, total: 37.5, estimate: false, free: false,
  });
  assert.equal(landedSingle(30, null, { model: 'per_item', us_first_item_usd: 6 }).total, 36);
  assert.equal(landedSingle(160, 6, { model: 'per_order', free_over_usd: 150 }).total, 160);
  const unknown = landedSingle(20, null, { model: 'per_item' });
  assert.equal(unknown.estimate, true);
  assert.equal(unknown.total, 27);
});

test('basket: flat unlimited charges once, per-order adds extras, threshold makes it free', () => {
  const items = [{ price: 30, shipping: 7.5 }, { price: 25, shipping: 7.5 }, { price: 40, shipping: 7.5 }];
  assert.equal(landedBasket(items, { model: 'flat_unlimited', us_flat_usd: 7.5 }).total, 102.5);
  assert.equal(landedBasket(items, { model: 'per_order', additional_item_usd: 1 }).shipping, 9.5);
  const free = landedBasket(items, { model: 'per_item', free_over_usd: 90 });
  assert.equal(free.shipping, 0);
  assert.equal(free.free, true);
  const near = landedBasket(items, { model: 'per_item', free_over_usd: 100 });
  assert.equal(near.toFree, 5);
  assert.equal(near.shipping, 22.5);
  assert.equal(near.estimate, true); // per-item combining is a guess
});

test('ranking: landed cost, then local wins ties, then rating', () => {
  const o = (landed: number, tier: string, rating_pct: number) => ({ landed, tier, rating_pct });
  const sorted = [o(40, 'go_to', 100), o(30.2, 'go_to', 99), o(30, 'specialist', 100), o(30.4, 'local', 98)].sort(compareOffers);
  assert.deepEqual(sorted.map((x) => x.tier), ['local', 'go_to', 'specialist', 'go_to']);
});

/* ---------- matching ---------- */

test('vinyl only', () => {
  for (const f of ['LP, Album', '2xLP, Album, RE', '12"', '7", Single', 'Vinyl', 'Box, Comp + 3xLP']) assert.ok(isVinyl(f), f);
  for (const f of ['CD, Album', 'Cass, Album', 'CDr', '', undefined]) assert.ok(!isVinyl(f), String(f));
});

test('search query drops edition notes and ANV markers', () => {
  assert.equal(searchQuery('Rush', 'Moving Pictures (40th Anniversary)'), 'Rush Moving Pictures');
  assert.equal(searchQuery('Tatsuro Yamashita*', 'Ride On Time = ライド・オン・タイム'), 'Tatsuro Yamashita Ride On Time');
  assert.equal(searchQuery('Various', 'Pacific Breeze'), 'Pacific Breeze');
});

/* ---------- database: seed, sync, offers ---------- */

const db = openDb(path.join(tmp, 'test.db'));
const acct = openAccount(db, new RequestQueue(0));
const now = new Date().toISOString();
function want(id: number, artist: string, title: string) {
  db.prepare(
    `INSERT INTO releases (release_id, title, artist, artists_json, labels_json, formats_json, updated_at)
     VALUES (?, ?, ?, ?, '[]', '[]', ?)`,
  ).run(id, title, artist, JSON.stringify([{ name: artist }]), now);
  db.prepare(`INSERT INTO want_items (release_id, date_added, last_seen_sync) VALUES (?, ?, 1)`).run(id, now);
}
want(100, 'Rush', 'Moving Pictures');
want(200, 'Art Blakey & The Jazz Messengers', 'Moanin\'');
want(300, 'Rush', 'Moving Pictures'); // a second pressing of the same album on the list

test('seed imports once, including excluded sellers, and never overwrites edits', () => {
  const n = importSeedIfEmpty(db, SEED_FIXTURE);
  assert.equal(n, 4);
  const all = listSellers(db);
  assert.equal(all.filter((s) => s.tier === 'excluded').length, 1);
  const mule = all.find((s) => s.username === 'recordmule')!;
  assert.equal(mule.shipping.model, 'flat_unlimited');
  assert.equal(mule.tier, 'go_to');
  updateSeller(db, 'recordmule', { notes: 'check first' });
  assert.equal(importSeedIfEmpty(db, SEED_FIXTURE), 0);
  assert.equal(listSellers(db).find((s) => s.username === 'recordmule')!.notes, 'check first');
});

const L = (id: number, rel: number, artist: string, title: string, price: number, extra: Record<string, unknown> = {}) => ({
  id, status: 'For Sale', condition: 'Near Mint (NM or M-)', ships_from: 'United States',
  price: { value: price, currency: 'USD' }, shipping_price: { value: 7.5, currency: 'USD' },
  uri: `https://www.discogs.com/sell/item/${id}`,
  release: { id: rel, artist, title, format: 'LP, Album', description: `${artist} - ${title} (LP, Album)` },
  ...extra,
});

test('a listing matches its exact pressing and other pressings of the same album', () => {
  const wants = wantKeys(db);
  const US = { shipsFrom: 'my_country' as const, country: 'United States' };
  // Exact for want 100, another pressing of the same album for want 300.
  assert.deepEqual(matchListing(L(1, 100, 'Rush', 'Moving Pictures', 30) as any, wants, US), [
    { want_release_id: 100, exact: true, score: 1 },
    { want_release_id: 300, exact: false, score: 1 },
  ]);
  const other = matchListing(L(2, 999, 'Rush', 'Moving Pictures', 25) as any, wants, US);
  assert.deepEqual(other.map((m) => [m.want_release_id, m.exact]), [[100, false], [300, false]]);
  assert.equal(matchListing(L(3, 998, 'Rush', 'Permanent Waves', 25) as any, wants, US).length, 0);
  // A 7" single named after the album is not another pressing of it.
  assert.equal(
    matchListing(L(6, 997, 'Rush', 'Moving Pictures', 5, { release: { id: 997, artist: 'Rush', title: 'Moving Pictures', format: '7", Single, Promo' } }) as any, wants, US).length,
    0,
  );
  assert.equal(matchListing(L(4, 100, 'Rush', 'Moving Pictures', 25, { ships_from: 'Japan' }) as any, wants, US).length, 0);
  assert.equal(
    matchListing(L(5, 100, 'Rush', 'Moving Pictures', 25, { release: { id: 100, artist: 'Rush', title: 'Moving Pictures', format: 'CD, Album' } }) as any, wants, US).length,
    0,
  );
});

test('refresh: full sync for small sellers, per-want search for big ones; stale rows removed', async () => {
  // Keep two sellers active so the test makes only a handful of (1.15 s spaced) requests.
  for (const s of listSellers(db)) if (!['recordmule', 'OmegaMusic'].includes(s.username)) updateSeller(db, s.username, { tier: 'excluded' });

  let round = 1;
  const queries: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    queries.push(url.pathname + url.search);
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json', 'x-discogs-ratelimit-remaining': '50' } });
    if (url.pathname === '/users/recordmule') return json({ username: 'recordmule', location: 'Monterey, California', seller_rating: 99.8, seller_num_ratings: 85919, num_for_sale: 67715 });
    if (url.pathname === '/users/OmegaMusic') return json({ username: 'OmegaMusic', location: 'Example City, US', seller_rating: 99.8, seller_num_ratings: 19232, num_for_sale: 150 });
    if (url.pathname === '/users/OmegaMusic/inventory') {
      const listings = round === 1
        ? [L(11, 100, 'Rush', 'Moving Pictures', 28), L(12, 500, 'Somebody', 'Else', 10), L(13, 777, 'Art Blakey & The Jazz Messengers', "Moanin'", 45), L(14, 777, 'Art Blakey & The Jazz Messengers', "Moanin'", 45)]
        : [L(13, 777, 'Art Blakey & The Jazz Messengers', "Moanin'", 45)];
      return json({ pagination: { page: 1, pages: 1, per_page: 100, items: listings.length }, listings });
    }
    if (url.pathname === '/users/recordmule/inventory') {
      const q = url.searchParams.get('q') ?? '';
      const listings = q.startsWith('Rush') ? [L(21, 100, 'Rush', 'Moving Pictures', 26.99), L(22, 100, 'Rush', 'Moving Pictures', 24, { release: { id: 100, artist: 'Rush', title: 'Moving Pictures', format: 'CD, Album' } })] : [];
      return json({ pagination: { page: 1, pages: 1, per_page: 100, items: listings.length }, listings });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  const r1 = await syncSellers(acct, () => {});
  const byName = Object.fromEntries(r1.map((r) => [r.seller, r]));
  assert.equal(byName.OmegaMusic.mode, 'full');
  assert.equal(byName.recordmule.mode, 'search');
  assert.equal(byName.OmegaMusic.matches, 4); // Rush x2 wants, Moanin' x2 copies
  assert.equal(byName.recordmule.matches, 2); // Rush for both Rush wants; the CD copy is ignored
  assert.ok(queries.some((q) => q.includes('q=Rush+Moving+Pictures')));
  const live = listSellers(db).find((s) => s.username === 'recordmule')!;
  assert.equal(live.num_for_sale, 67715);
  assert.ok(live.synced_at && live.inventory_synced_at);

  const offers = offersByWant(db);
  const rush = offers.get(100)!;
  // Omega: 28 + 7.50 = 35.50 (local); Record Mule 26.99 + 7.50 = 34.49. More than 50c apart, so cheapest wins.
  assert.deepEqual(rush.exact.map((o) => o.seller), ['recordmule', 'OmegaMusic']);
  assert.equal(rush.best!.landed, 34.49);
  assert.equal(offers.get(200)!.exact.length, 0);
  assert.equal(offers.get(200)!.other[0].seller, 'OmegaMusic');
  assert.equal(offers.get(200)!.other.length, 1); // two identical copies fold into one offer
  assert.equal(offers.get(200)!.other[0].copies, 2);

  const baskets = sellerBaskets(db);
  assert.equal(baskets[0].seller, 'OmegaMusic');
  // Omega's one Rush copy matches both Rush wants but fills only one of them.
  assert.equal(baskets[0].picks.length, 2);
  assert.equal(new Set(baskets[0].picks.map((p) => p.listing_id)).size, 2);

  // A seller's stock list: every want they have, each with its copies, exact first.
  const stock = sellerStock(db, 'omegamusic');
  assert.deepEqual(stock.items.map((i) => i.release_id).sort(), [100, 200, 300]);
  const rushStock = stock.items.find((i) => i.release_id === 100)!;
  assert.equal(rushStock.offers[0].exact, true);
  assert.equal(stock.items.find((i) => i.release_id === 200)!.offers[0].copies, 2);
  assert.equal(stock.basket!.seller, 'OmegaMusic');

  // Second run: Omega sold the Rush copy, so its row goes.
  round = 2;
  await syncSellers(acct, () => {}, 'OmegaMusic');
  assert.deepEqual(offersByWant(db).get(100)!.exact.map((o) => o.seller), ['recordmule']);
});

test('E6: reading a whole inventory never asks for a page past 100 (Discogs refuses them)', async () => {
  db.prepare(`UPDATE sellers SET inventory_mode='full' WHERE username='examplespecialist'`).run();
  const pages: number[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const page = Number(new URL(String(input)).searchParams.get('page'));
    pages.push(page);
    return new Response(JSON.stringify({ pagination: { page, pages: 150, per_page: 100, items: 15_000 }, listings: [] }), {
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const r = await syncSellerInventory(acct, getSeller(db, 'examplespecialist')!);
  assert.equal(r.error, null);
  assert.equal(pages.length, 100);
  assert.equal(Math.max(...pages), 100);
});
