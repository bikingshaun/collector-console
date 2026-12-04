// Runs the real sync code against a fake Discogs API (no network, no token needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
process.env.DATA_DIR = tmp;
process.env.DISCOGS_TOKEN = 'test-token';
process.env.DISCOGS_USERNAME = 'tester';

const { openDb } = await import('../server/db.js');
const { syncCollection, syncWants, syncDetails, syncCovers, artistDisplay } = await import('../server/discogs/sync.js');
const { openAccount } = await import('../server/settings.js');

const bi = (id: number, title: string) => ({
  id, master_id: id * 10, title, year: 1982, thumb: `https://i.discogs.com/t${id}.jpg`, cover_image: `https://i.discogs.com/c${id}.jpg`,
  artists: [{ id: 1, name: 'Tatsuro Yamashita (2)', anv: '', join: '' }],
  labels: [{ id: 5, name: 'Moon Records (3)', catno: `MOON-${id}` }],
  formats: [{ name: 'Vinyl', qty: '1', descriptions: ['LP', 'Album'], text: '180g' }],
  genres: ['Pop'], styles: ['City Pop'],
});
let collectionIds: number[] = [];
const requests: string[] = [];
let lastAt = 0; let minGap = Infinity;

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.hostname === 'api.discogs.com') {
    const t = Date.now(); if (lastAt) minGap = Math.min(minGap, t - lastAt); lastAt = t;
    requests.push(url.pathname + url.search);
    assert.equal((init?.headers as any).Authorization, 'Discogs token=test-token');
    assert.match((init?.headers as any)['User-Agent'], /CollectorConsole/);
  }
  const json = (body: unknown) => new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'x-discogs-ratelimit': '60', 'x-discogs-ratelimit-remaining': '50', 'x-discogs-ratelimit-used': '10' },
  });
  const page = Number(url.searchParams.get('page') ?? 1);
  if (url.pathname.endsWith('/collection/folders/0/releases')) {
    const per = 2; const slice = collectionIds.slice((page - 1) * per, page * per);
    return json({
      pagination: { page, pages: Math.max(1, Math.ceil(collectionIds.length / per)), per_page: per, items: collectionIds.length },
      releases: slice.map((id) => ({ id, instance_id: id + 1000, folder_id: 1, date_added: `2026-11-0${id}T10:00:00-08:00`, rating: 0, basic_information: bi(id, `Album ${id}`) })),
    });
  }
  if (url.pathname.endsWith('/wants')) {
    return json({ pagination: { page: 1, pages: 1, per_page: 100, items: 1 },
      wants: [{ id: 99, date_added: '2026-10-01T00:00:00-07:00', rating: 5, notes: 'Essential', basic_information: bi(99, 'For You') }] });
  }
  if (url.pathname.startsWith('/releases/')) return json({ id: Number(url.pathname.split('/')[2]), country: 'Japan', released: '1982-01-21', tracklist: [] });
  if (url.hostname === 'i.discogs.com') return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
  return new Response('{}', { status: 404 });
}) as typeof fetch;

const db = openDb();
const acct = openAccount(db); // the real shared queue, so the spacing test below means something
const quiet = () => {};
const count = (sql: string) => db.prepare(sql).pluck().get();

test('artist names drop Discogs (n) suffix', () => {
  assert.equal(artistDisplay([{ id: 1, name: 'Yellow Magic Orchestra (2)', join: '&' }, { id: 2, name: 'Ryuichi Sakamoto' }]), 'Yellow Magic Orchestra & Ryuichi Sakamoto');
});

test('first collection sync pulls every page', async () => {
  collectionIds = [1, 2, 3, 4, 5];
  const r = await syncCollection(acct, quiet);
  assert.equal(r.status, 'ok');
  assert.equal(count('SELECT COUNT(*) FROM collection_items'), 5);
  assert.equal(r.remoteTotal, 5); assert.equal(r.added, 5);
  const row: any = db.prepare('SELECT * FROM releases WHERE release_id=3').get();
  assert.equal(row.artist, 'Tatsuro Yamashita');
  assert.equal(row.catno, 'MOON-3');
  assert.equal(row.label, 'Moon Records');
  assert.equal(row.format_notes, 'Vinyl, LP, Album, 180g');
});

test('re-sync picks up additions and removals', async () => {
  collectionIds = [1, 2, 4, 5, 6, 7];
  const r = await syncCollection(acct, quiet);
  assert.equal(r.added, 2); assert.equal(r.removed, 1);
  assert.equal(count('SELECT COUNT(*) FROM collection_items'), 6);
  assert.equal(count('SELECT COUNT(*) FROM collection_items WHERE release_id=3'), 0);
});

test('want list keeps owner notes and rating', async () => {
  const r = await syncWants(acct, quiet);
  assert.equal(r.items, 1);
  const w: any = db.prepare('SELECT * FROM want_items').get();
  assert.equal(w.notes, 'Essential'); assert.equal(w.rating, 5);
});

test('covers cached on disk, details backfilled once', async () => {
  const c = await syncCovers(db, quiet);
  assert.equal(c.status, 'ok');
  assert.ok(fs.existsSync(path.join(tmp, 'covers', '1.jpg')));
  const before = requests.length;
  const d = await syncDetails(acct, quiet, 2);
  assert.equal(d.items, 2);
  assert.equal(requests.length - before, 2);
  const d2 = await syncDetails(acct, quiet);
  assert.equal(d2.items, 5); // 6 owned + 1 wanted = 7, minus the 2 already done
  assert.equal(count("SELECT COUNT(*) FROM releases WHERE country='Japan'"), 7);
});

test('API calls are spaced at least 1.15 s apart (≤53/min)', () => {
  assert.ok(minGap >= 1140, `min gap ${minGap}ms`);
});
