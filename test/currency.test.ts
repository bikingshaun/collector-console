// Curated sellers for everyone: acceptance criteria F0 (local currency), F1 (default list),
// F2 (removed defaults stay removed) and F3 (country-aware matching).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-currency-'));
process.env.DATA_DIR = tmp;
delete process.env.DISCOGS_TOKEN;

const { openDb } = await import('../server/db.js');
const { RequestQueue } = await import('../server/discogs/client.js');
const settings = await import('../server/settings.js');
const { shipsToUser, syncSellerInventory, wantKeys } = await import('../server/sellers/inventory.js');
const { offersByWant } = await import('../server/sellers/offers.js');
const { findSeedFile, importSeedIfEmpty, listSellers, removeSeller, getSeller, SELLER_TIERS } = await import('../server/sellers/registry.js');
const { checkRelease, listingUrl, shopWantsUrl } = await import('../server/prices.js');

const db = openDb(path.join(tmp, 'console.db'));
const acct = settings.openAccount(db, new RequestQueue(0));
const TOKEN = 'k'.repeat(30);
settings.writeSetting(db, 'discogs_token', TOKEN);
settings.writeSetting(db, 'username', 'tester');
settings.writeSetting(db, 'country', 'United States');

const now = new Date().toISOString();
db.prepare(
  `INSERT INTO releases (release_id, title, artist, artists_json, labels_json, formats_json, updated_at)
   VALUES (100, 'Moving Pictures', 'Rush', '[{"name":"Rush"}]', '[]', '[]', ?)`,
).run(now);
db.prepare(`INSERT INTO want_items (release_id, date_added, last_seen_sync) VALUES (100, ?, 1)`).run(now);

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const listing = (id: number, price: number, currency: string, shipsFrom: string, ship: number | null) => ({
  id, status: 'For Sale', condition: 'Near Mint (NM or M-)', ships_from: shipsFrom,
  price: { value: price, currency }, shipping_price: ship == null ? null : { value: ship, currency },
  uri: `https://www.discogs.com/sell/item/${id}`,
  release: { id: 100, artist: 'Rush', title: 'Moving Pictures', format: 'LP, Album', description: 'Rush - Moving Pictures (LP, Album)' },
});

/* ---------- F3: who ships to the user ---------- */

test('F3: anywhere = own country, or abroad with a shipping quote; my_country = own country only', () => {
  const any = { shipsFrom: 'anywhere' as const, country: 'United States' };
  const mine = { shipsFrom: 'my_country' as const, country: 'United States' };
  assert.equal(shipsToUser(listing(1, 10, 'USD', 'United States', null) as any, any), true);
  assert.equal(shipsToUser(listing(2, 10, 'GBP', 'United Kingdom', 12) as any, any), true);
  assert.equal(shipsToUser(listing(3, 10, 'GBP', 'United Kingdom', null) as any, any), false, 'no quote: does not ship to you');
  assert.equal(shipsToUser(listing(4, 10, 'GBP', 'United Kingdom', 12) as any, mine), false);
  assert.equal(shipsToUser(listing(5, 10, 'USD', 'United States', 7) as any, mine), true);
});

test('F3: Discogs links follow the user’s choice', () => {
  assert.doesNotMatch(listingUrl(db, 100), /ships_from/);
  settings.updateSettings(db, { sellerShipsFrom: 'my_country' });
  assert.match(listingUrl(db, 100), /ships_from=United\+States&/);
  assert.match(shopWantsUrl(db), /mywants\?ships_from=United\+States&/);
  settings.updateSettings(db, { sellerShipsFrom: 'anywhere' });
});

/* ---------- F1 / F2: default sellers ---------- */

test('F1: the shipped default list is small, valid and impersonal', () => {
  const seed = JSON.parse(fs.readFileSync(findSeedFile()!, 'utf8'));
  assert.ok(seed.sellers.length >= 5 && seed.sellers.length <= 10, `${seed.sellers.length} sellers`);
  const names = seed.sellers.map((s: any) => s.username.toLowerCase());
  assert.equal(new Set(names).size, names.length, 'no duplicates');
  for (const s of seed.sellers) {
    assert.ok(SELLER_TIERS.includes(s.tier) && s.tier !== 'local' && s.tier !== 'excluded', `${s.username} tier`);
    assert.ok(['flat_unlimited', 'per_order', 'per_item'].includes(s.shipping?.model), `${s.username} shipping model`);
    assert.ok(!s.local && !('notes' in s), `${s.username} carries personal notes`);
  }
});

test('F2: defaults import once; removed ones never come back, even if all are removed', () => {
  const n = importSeedIfEmpty(db);
  assert.ok(n >= 5);
  for (const s of listSellers(db)) removeSeller(db, s.username);
  assert.equal(importSeedIfEmpty(db), 0);
  assert.equal(listSellers(db).length, 0);
});

/* ---------- F0: everything in the user's currency ---------- */

test('F0: a seller pricing in GBP is converted at Discogs’ rate, asking once per currency', async () => {
  settings.updateSettings(db, { currency: 'USD' });
  db.prepare(`INSERT INTO sellers (username, tier, shipping_json, inventory_mode, created_at, updated_at) VALUES ('ukshop', 'go_to', '{"model":"per_item"}', 'full', ?, ?)`).run(now, now);
  const conversions: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname === '/users/ukshop/inventory') {
      return json({ pagination: { page: 1, pages: 1, per_page: 100, items: 2 }, listings: [listing(11, 20, 'GBP', 'United Kingdom', 10), listing(12, 30, 'GBP', 'United Kingdom', 10)] });
    }
    if (url.pathname.startsWith('/marketplace/listings/')) {
      conversions.push(url.pathname + url.search);
      const id = Number(url.pathname.split('/').pop());
      const gbp = id === 11 ? 20 : 30;
      return json({ id, price: { value: gbp * 1.25, currency: url.searchParams.get('curr_abbr') } });
    }
    return json({}, 404);
  }) as typeof fetch;

  const r = await syncSellerInventory(acct, getSeller(db, 'ukshop')!, wantKeys(db));
  assert.equal(r.error, null);
  assert.equal(r.matches, 2);
  assert.equal(conversions.length, 1, 'one conversion call for the currency, reused');
  assert.match(conversions[0], /curr_abbr=USD/);
  const rows = db.prepare(`SELECT listing_id, price, currency, shipping, orig_price, orig_currency, orig_shipping FROM seller_listings ORDER BY listing_id`).all() as any[];
  assert.deepEqual(rows[0], { listing_id: 11, price: 25, currency: 'USD', shipping: 12.5, orig_price: 20, orig_currency: 'GBP', orig_shipping: 10 });
  assert.equal(rows[1].price, 37.5);
  const best = offersByWant(db, 100).get(100)!.best!;
  assert.equal(best.currency, 'USD');
  assert.equal(best.landed, 37.5);
});

test('F0: after a currency change, offers in the old currency are hidden until re-matched', () => {
  settings.updateSettings(db, { currency: 'EUR' });
  assert.equal(offersByWant(db, 100).get(100), undefined);
  settings.updateSettings(db, { currency: 'USD' });
  assert.ok(offersByWant(db, 100).get(100));
});

test('F0: a ceiling only alerts against prices in the currency it was set in', async () => {
  globalThis.fetch = (async (input: string | URL) => {
    const cur = new URL(String(input)).searchParams.get('curr_abbr');
    return json({ lowest_price: { value: 10, currency: cur }, num_for_sale: 3, blocked_from_sale: false });
  }) as typeof fetch;
  db.prepare(`INSERT INTO want_settings (release_id, ceiling, ceiling_currency, updated_at) VALUES (100, 20, 'USD', ?)`).run(now);

  settings.updateSettings(db, { currency: 'GBP' });
  assert.equal(await checkRelease(acct, 100), null, '£10 is not compared with a $20 ceiling');
  settings.updateSettings(db, { currency: 'USD' });
  const a = await checkRelease(acct, 100);
  assert.ok(a, '$10 under a $20 ceiling alerts');
  assert.equal(a!.currency, 'USD');
});

test('F0: prices are requested in the user’s currency', async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL) => {
    asked.push(new URL(String(input)).searchParams.get('curr_abbr') ?? '');
    return json({ lowest_price: null, num_for_sale: 0, blocked_from_sale: false });
  }) as typeof fetch;
  settings.updateSettings(db, { currency: 'JPY' });
  await checkRelease(acct, 100);
  assert.deepEqual(asked, ['JPY']);
});
