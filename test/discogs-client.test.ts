// Discogs integration rules: acceptance criteria E2, E3, E4, E6.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-client-'));
const { config, APP_VERSION } = await import('../server/config.js');
const { createDiscogsClient, DiscogsError, fetchImage, RequestQueue } = await import('../server/discogs/client.js');

const root = path.resolve(import.meta.dirname, '..');
const token = () => 'x'.repeat(10) + 'y'.repeat(10);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Serve the given responses in order; record each request. */
function serve(...responses: (() => Response)[]) {
  const seen: { url: string; ua: string }[] = [];
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    seen.push({ url: String(input), ua: ((init?.headers ?? {}) as Record<string, string>)['User-Agent'] });
    const next = responses.shift();
    if (!next) throw new Error('unexpected request');
    return next();
  }) as typeof fetch;
  return seen;
}

test('E2: a 429 is retried, and the wait is reported with its reason', async () => {
  const q = new RequestQueue(0);
  const c = createDiscogsClient({ get: token }, q);
  const seen = serve(() => json({ message: 'slow down' }, 429), () => json({ ok: 1 }));
  assert.deepEqual(await c.get('/oauth/identity'), { ok: 1 });
  assert.equal(seen.length, 2);
  assert.equal(q.health.lastRetry?.reason, 'Discogs rate limit reached');
  assert.equal(q.health.lastRetry?.waitSeconds, 30);
});

test('E2: server errors are retried with back-off, then give up', async () => {
  const q = new RequestQueue(0);
  const c = createDiscogsClient({ get: token }, q);
  const seen = serve(() => json({}, 503), () => json({}, 502), () => json({ ok: 2 }));
  assert.deepEqual(await c.get('/x'), { ok: 2 });
  assert.equal(seen.length, 3);
  serve(...Array.from({ length: 5 }, () => () => json({ message: 'down' }, 503)));
  await assert.rejects(c.get('/x'), (e: unknown) => e instanceof DiscogsError && e.status === 503);
});

test('E2: a 404 is not retried', async () => {
  const c = createDiscogsClient({ get: token }, new RequestQueue(0));
  const seen = serve(() => json({ message: 'Release not found.' }, 404));
  await assert.rejects(c.get('/releases/1'), /404/);
  assert.equal(seen.length, 1);
});

test('E3: the User-Agent names the app, its version and the repo, and nothing personal', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(APP_VERSION, pkg.version);
  assert.equal(config.discogs.userAgent, `CollectorConsole/${pkg.version} +https://github.com/bikingshaun/collector-console`);
  const seen = serve(() => json({}), () => new Response(new Uint8Array([1])));
  await createDiscogsClient({ get: token }, new RequestQueue(0)).get('/x');
  await fetchImage('https://i.discogs.com/a.jpg');
  assert.ok(seen.every((r) => r.ua === config.discogs.userAgent));
});

test('E4: cover downloads only go to Discogs image servers, never its web pages', async () => {
  serve();
  await assert.rejects(fetchImage('https://www.discogs.com/release/1'), /Not a Discogs image URL/);
  await assert.rejects(fetchImage('https://api.discogs.com/releases/1'), /Not a Discogs image URL/);
  await assert.rejects(fetchImage('https://example.com/a.jpg'), /Not a Discogs image URL/);
  await assert.rejects(fetchImage('http://i.discogs.com/a.jpg'), /Not a Discogs image URL/);
});

test('E4: the server fetches only from the Discogs client and ntfy (no scraping)', () => {
  const dir = path.join(root, 'server');
  const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'));
  const fetching = files.filter((f) => /\bfetch\(/.test(fs.readFileSync(path.join(dir, f), 'utf8'))).sort();
  assert.deepEqual(fetching, ['discogs/client.ts', 'prices.ts']);
  assert.match(fs.readFileSync(path.join(dir, 'prices.ts'), 'utf8'), /fetch\('https:\/\/ntfy\.sh\/'/);
});
