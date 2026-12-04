// First run and settings: acceptance criteria B5, D2, D3, D4b, D4d, D6, D7, I1, I3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-setup-'));
process.env.DATA_DIR = tmp;
delete process.env.DISCOGS_TOKEN;
delete process.env.DISCOGS_USERNAME;

const { config } = await import('../server/config.js');
const { openDb } = await import('../server/db.js');
const { RequestQueue, createDiscogsClient, fetchImage } = await import('../server/discogs/client.js');
const settings = await import('../server/settings.js');
const sync = await import('../server/discogs/sync.js');
const { pick } = await import('../server/spin.js');

// Fake tokens, built at runtime so the secret scanners don't mistake them for real ones.
const fake = (word: string, tail: string) => word.repeat(4) + tail;
const GOOD = fake('GoodToken', '1234');
const OTHER = fake('OtherToken', '9876');
const REVOKED = fake('RevokedToken', '0000');

/* ---------- fake Discogs ---------- */

type Call = { url: URL; auth: string | null; method: string };
const calls: Call[] = [];
let users: Record<string, { username: string; location: string; curr_abbr: string }> = {
  [GOOD]: { username: 'alice', location: 'Leeds, UK', curr_abbr: 'GBP' },
  [OTHER]: { username: 'bob', location: 'Austin, TX', curr_abbr: 'USD' },
};
let collectionSize = 0;
let wantsSize = 0;
let hang: Promise<void> | null = null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-discogs-ratelimit-remaining': '50' } });

const basic = (id: number) => ({
  id, title: `Album ${id}`, year: 1990, artists: [{ id: 1, name: 'Artist' }], labels: [], formats: [], genres: ['Jazz'], styles: [],
  cover_image: `https://i.discogs.com/${id}.jpg`, thumb: '',
});

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const auth = ((init?.headers ?? {}) as Record<string, string>).Authorization ?? null;
  calls.push({ url, auth, method: init?.method ?? 'GET' });
  if (url.hostname === 'i.discogs.com') return new Response(new Uint8Array([0xff, 0xd8]));
  if (hang) await hang;
  const token = auth?.replace('Discogs token=', '') ?? '';
  const me = users[token];
  if (!me) return json({ message: 'You must authenticate to access this resource.' }, 401);
  const p = url.pathname;
  const page = Number(url.searchParams.get('page') ?? 1);
  const per = Number(url.searchParams.get('per_page') ?? 100);
  const pageOf = (n: number, key: string, make: (i: number) => unknown) => {
    const ids = Array.from({ length: Math.max(0, Math.min(per, n - (page - 1) * per)) }, (_, i) => (page - 1) * per + i + 1);
    return json({ pagination: { page, pages: Math.max(1, Math.ceil(n / per)), per_page: per, items: n }, [key]: ids.map(make) });
  };
  if (p === '/oauth/identity') return json({ username: me.username });
  if (p === `/users/${me.username}`) return json(me);
  if (p === `/users/${me.username}/collection/folders/0`) return json({ count: collectionSize });
  if (p === `/users/${me.username}/collection/folders/0/releases`)
    return pageOf(collectionSize, 'releases', (i) => ({ id: i, instance_id: i, folder_id: 1, date_added: '2026-01-01T00:00:00Z', basic_information: basic(i as number) }));
  if (p === `/users/${me.username}/wants`)
    return pageOf(wantsSize, 'wants', (i) => ({ id: 100_000 + (i as number), date_added: '2026-01-01T00:00:00Z', basic_information: basic(100_000 + (i as number)) }));
  if (p.startsWith('/releases/')) return json({ id: Number(p.split('/')[2]), country: 'UK' });
  return json({ message: 'not found' }, 404);
}) as typeof fetch;

const db = openDb(path.join(tmp, 'console.db'));
const queue = new RequestQueue(0);
const acct = settings.openAccount(db, queue);
sync.setCoverPause(0);
const quiet = () => {};

/* ---------- D1-D3: connecting ---------- */

test('D1: a fresh install needs setup', () => {
  const s = settings.publicSettings(db);
  assert.equal(s.tokenSet, false);
  assert.equal(s.needsSetup, true);
  assert.equal(settings.isConnected(acct), false);
});

test('D3: a malformed token is refused without calling Discogs', async () => {
  const before = calls.length;
  await assert.rejects(settings.connectDiscogs(acct, 'not a token'), settings.TokenRejectedError);
  assert.equal(calls.length, before);
});

test('D3: a token Discogs rejects is not saved', async () => {
  await assert.rejects(settings.connectDiscogs(acct, fake('WrongToken', '0000')), /did not accept/);
  assert.equal(settings.publicSettings(db).tokenSet, false);
});

test('D2: a good token fills in username, currency, location and country from Discogs', async () => {
  const r = await settings.connectDiscogs(acct, `  ${GOOD}  `);
  assert.deepEqual(r, { username: 'alice', changedAccount: false });
  const s = settings.publicSettings(db);
  assert.equal(s.username, 'alice');
  assert.equal(s.currency, 'GBP');
  assert.equal(s.location, 'Leeds, UK');
  assert.equal(s.country, 'United Kingdom');
  assert.equal(s.needsSetup, false);
  assert.ok(settings.isConnected(acct));
});

test('country guesses from free-text locations', () => {
  assert.equal(settings.guessCountry('Austin, TX'), 'United States');
  assert.equal(settings.guessCountry('Portland, OR 97201'), 'United States');
  assert.equal(settings.guessCountry('Brooklyn, NY, USA'), 'United States');
  assert.equal(settings.guessCountry('Berlin, Germany'), 'Germany');
  assert.equal(settings.guessCountry('Toronto, Canada'), 'Canada');
  assert.equal(settings.guessCountry(''), null);
});

/* ---------- B5: the token stays secret ---------- */

test('B5: settings sent to the browser never contain the token, only its last 4 characters', () => {
  const s = settings.publicSettings(db);
  assert.ok(!JSON.stringify(s).includes(GOOD), 'token leaked');
  assert.equal(s.tokenLast4, '1234');
  assert.equal(s.tokenSource, 'settings');
});

test('B5: the token is only ever sent to api.discogs.com', async () => {
  await fetchImage('https://i.discogs.com/1.jpg');
  for (const c of calls) {
    if (c.auth) assert.equal(c.url.host, 'api.discogs.com', `token sent to ${c.url.host}`);
  }
  assert.ok(calls.some((c) => c.url.host === 'i.discogs.com' && c.auth === null));
  await assert.rejects(acct.discogs.get('https://example.com/steal'), /Refusing to send the Discogs token/);
  await assert.rejects(acct.discogs.get('http://api.discogs.com/oauth/identity'), /Refusing/);
});

test('E1: the client only sends GET requests', () => {
  assert.ok(calls.filter((c) => c.url.host === 'api.discogs.com').every((c) => c.method === 'GET'));
});

/* ---------- D7: settings storage and environment overrides ---------- */

test('D7: settings are saved in the database and validated', () => {
  settings.updateSettings(db, { currency: 'EUR', country: 'Ireland', ntfyTopic: 'my-alerts', syncIntervalHours: 12 });
  const fresh = settings.getSettings(db);
  assert.equal(fresh.currency, 'EUR');
  assert.equal(fresh.country, 'Ireland');
  assert.equal(fresh.ntfyTopic, 'my-alerts');
  assert.equal(fresh.syncIntervalHours, 12);
  assert.throws(() => settings.updateSettings(db, { currency: 'XYZ' }), /Currency must be/);
  assert.throws(() => settings.updateSettings(db, { ntfyTopic: 'has spaces' }), /ntfy topic/);
  assert.throws(() => settings.updateSettings(db, { syncIntervalHours: 0 }), /between 1 and 720/);
});

test('D7: environment values win and lock the field', () => {
  config.env.currency = 'JPY';
  config.env.token = OTHER;
  try {
    assert.equal(settings.getSettings(db).currency, 'JPY');
    const s = settings.publicSettings(db);
    assert.ok(s.locked.includes('currency') && s.locked.includes('token'));
    assert.equal(s.tokenSource, 'env');
    assert.throws(() => settings.updateSettings(db, { currency: 'USD' }), /set in the environment/);
  } finally {
    config.env.currency = null;
    config.env.token = null;
  }
  assert.equal(settings.getSettings(db).currency, 'EUR');
});

/* ---------- I1/I3: one client per account, token read from its store ---------- */

test('I1/I3: the client reads the token from the account store on every request', async () => {
  let current = GOOD;
  const client = createDiscogsClient({ get: () => current }, queue);
  assert.equal((await client.get<{ username: string }>('/oauth/identity')).username, 'alice');
  current = OTHER;
  assert.equal((await client.get<{ username: string }>('/oauth/identity')).username, 'bob');
});

test('I1: no module outside settings.ts reads the token from the environment', () => {
  const dir = path.resolve(import.meta.dirname, '..', 'server');
  const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'));
  const offenders = files.filter((f) => f !== 'settings.ts' && /env\.token|process\.env\.DISCOGS_TOKEN/.test(fs.readFileSync(path.join(dir, f), 'utf8')) && f !== 'config.ts');
  assert.deepEqual(offenders, []);
});

/* ---------- D6: empty collection and want list ---------- */

test('D6: an empty collection and want list sync cleanly', async () => {
  collectionSize = 0;
  wantsSize = 0;
  const results = await sync.syncAll(acct, quiet);
  assert.ok(results.every((r) => r.status === 'ok'), JSON.stringify(results));
  assert.equal(pick(db, {}).pick, null);
});

/* ---------- D4b: the estimate matches a real run ---------- */

test('D4b: the estimate is within 25% of a simulated 2,000-record sync', async () => {
  collectionSize = 2000;
  wantsSize = 150;
  const { estimate } = await sync.countForEstimate(acct);
  const before = calls.filter((c) => c.url.host === 'api.discogs.com').length;
  let listsDone = false;
  const results = await sync.syncAll(acct, quiet, { onListsDone: () => (listsDone = true) });
  const actual = calls.filter((c) => c.url.host === 'api.discogs.com').length - before;
  assert.ok(results.every((r) => r.status === 'ok'), JSON.stringify(results));
  assert.ok(listsDone, 'D4c: lists reported usable before covers/details');
  const ratio = estimate.apiCalls / actual;
  assert.ok(ratio > 0.75 && ratio < 1.25, `estimated ${estimate.apiCalls} calls, made ${actual}`);
  // About 2,150 calls at 1.15 s plus covers: roughly 45 minutes.
  assert.ok(estimate.seconds > 40 * 60 && estimate.seconds < 55 * 60, `${estimate.seconds}s`);
});

test('D4b: a later sync with nothing new is estimated in seconds, not minutes', async () => {
  const { estimate } = await sync.countForEstimate(acct);
  assert.equal(estimate.detailCalls, 0);
  assert.ok(estimate.seconds < 60, `${estimate.seconds}s`);
});

/* ---------- D4d: a stalled sync says why ---------- */

test('D4a/D4d: progress reports an ETA, and a stall with its reason', async () => {
  let release!: () => void;
  hang = new Promise((r) => (release = r));
  const running = sync.syncAll(acct, quiet);
  await new Promise((r) => setTimeout(r, 20));
  const p = sync.syncProgress(queue)!;
  assert.ok(p, 'progress while running');
  assert.equal(p.firstSync, false);
  assert.equal(p.stalled, null);
  queue.noteWait('Discogs rate limit reached', 30);
  const later = sync.syncProgress(queue, Date.now() + sync.STALL_MS + 1000)!;
  assert.deepEqual(later.stalled?.reason, 'Discogs rate limit reached');
  hang = null;
  release();
  await running;
  assert.equal(sync.syncProgress(queue), null);
});

/* ---------- Token revoked, and switching accounts ---------- */

test('D3: a token revoked later sends the user back to setup', async () => {
  const saved = users[GOOD];
  delete users[GOOD];
  try {
    await sync.syncAll(acct, quiet);
    const s = settings.publicSettings(db);
    assert.equal(s.needsSetup, true);
    assert.match(s.tokenError ?? '', /stopped accepting/);
    assert.equal(settings.isConnected(acct), false);
  } finally {
    users[GOOD] = saved;
  }
  await settings.connectDiscogs(acct, GOOD);
  assert.equal(settings.publicSettings(db).needsSetup, false);
});

test('D3: a rejection only applies to the token it was about (e.g. a new token put in .env)', async () => {
  config.env.token = REVOKED;
  try {
    await sync.syncAll(acct, quiet);
    assert.equal(settings.publicSettings(db).needsSetup, true);
    config.env.token = GOOD;
    assert.equal(settings.publicSettings(db).needsSetup, false, 'new token is not blamed for the old one');
  } finally {
    config.env.token = null;
  }
});

test('connecting a different Discogs account clears the previous one’s records', async () => {
  assert.ok((db.prepare('SELECT COUNT(*) FROM collection_items').pluck().get() as number) > 0);
  const r = await settings.connectDiscogs(acct, OTHER);
  assert.deepEqual(r, { username: 'bob', changedAccount: true });
  assert.equal(db.prepare('SELECT COUNT(*) FROM collection_items').pluck().get(), 0);
  assert.equal(db.prepare('SELECT COUNT(*) FROM want_items').pluck().get(), 0);
  assert.equal(settings.getSettings(db).country, 'United States');
});
