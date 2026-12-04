import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-spin-'));
const { openDb } = await import('../server/db.js');
const { candidates, logPlay, pick } = await import('../server/spin.js');

const db = openDb();
const DAY = 86_400_000;
const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString();

function addRecord(id: number, artist: string, opts: { added?: number; genres?: string[]; styles?: string[]; year?: number } = {}) {
  db.prepare(
    `INSERT INTO releases (release_id, title, artist, artists_json, year, labels_json, formats_json, genres_json, styles_json, updated_at)
     VALUES (?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?)`,
  ).run(id, `Album ${id}`, artist, JSON.stringify([{ id, name: artist }]), opts.year ?? 1985,
    JSON.stringify(opts.genres ?? ['Rock']), JSON.stringify(opts.styles ?? []), iso(0));
  db.prepare(`INSERT INTO collection_items (instance_id, release_id, folder_id, date_added, rating, last_seen_sync) VALUES (?, ?, 1, ?, 0, 1)`)
    .run(id + 10_000, id, iso(opts.added ?? 400));
}

for (let i = 1; i <= 40; i++) addRecord(i, `Artist ${i}`);
addRecord(41, 'Tatsuro Yamashita', { styles: ['City Pop'], genres: ['Pop'], year: 1982 });
addRecord(42, 'Fresh Band', { added: 5 });
addRecord(43, 'Zara Larsson');
// Spin half the collection within the last 14 days
for (let i = 1; i <= 20; i++) logPlay(db, i, iso(i % 14));
logPlay(db, 30, iso(200));

test('records spun in the last 14 days never come up in 20 picks', () => {
  const recent = new Set(Array.from({ length: 20 }, (_, i) => i + 1));
  for (let n = 0; n < 20; n++) {
    const { pick: p } = pick(db, {}, []);
    assert.ok(p, 'got a pick');
    assert.ok(!recent.has(p!.release_id), `picked recently spun ${p!.release_id}`);
  }
});

test('weights: never spun > spun long ago, new arrivals boosted', () => {
  const pool = candidates(db, {}, [], [], now);
  const w = (id: number) => pool.find((c) => c.release_id === id)!.weight;
  assert.ok(w(31) > w(30), 'never spun outweighs spun 200 days ago');
  assert.ok(w(42) >= w(31) * 2.9, 'new arrival gets ×3');
  assert.match(pool.find((c) => c.release_id === 42)!.reason, /New arrival/);
});

test('what is playing in Roon, and its artist, are left out', () => {
  const pool = candidates(db, {}, [{ artist: 'Zara Larsson / PinkPantheress', album: 'Album 35' }]);
  const ids = new Set(pool.map((c) => c.release_id));
  assert.ok(!ids.has(43), 'artist playing now excluded');
  assert.ok(!ids.has(35), 'album playing now excluded');
});

test('filters narrow the pool', () => {
  assert.deepEqual(candidates(db, { styles: ['City Pop'] }).map((c) => c.release_id), [41]);
  assert.deepEqual(candidates(db, { decades: [1980], styles: ['City Pop'] }).map((c) => c.release_id), [41]);
  assert.equal(candidates(db, { decades: [1990] }).length, 0);
});

test('shuffle-again exclusions are respected, then reset when exhausted', () => {
  const all = candidates(db, {}).map((c) => c.release_id);
  const { pick: p } = pick(db, {}, [], all.slice(1));
  assert.equal(p!.release_id, all[0]);
  assert.ok(pick(db, {}, [], all).pick, 'falls back to the full pool');
});
