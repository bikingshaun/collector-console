// Acceptance criteria C1, C2: Collector Console has no Roon code, packages or tables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

function filesUnder(dir: string): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(rel) : [rel];
  });
}

test('C1: no Roon packages', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  assert.deepEqual(deps.filter((d) => /roon/i.test(d)), []);
});

test('C1: no Roon code in the server or the web app', () => {
  const hits = [...filesUnder('server'), ...filesUnder('web')].filter((f) =>
    /roon/i.test(f) || /roon/i.test(fs.readFileSync(path.join(root, f), 'utf8')),
  );
  assert.deepEqual(hits, []);
});

test('C2: the schema has no Roon tables; plays and moods remain', async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-noroon-'));
  const { openDb } = await import('../server/db.js');
  const db = openDb(path.join(process.env.DATA_DIR, 'console.db'));
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).pluck().all() as string[]);
  assert.deepEqual(tables.filter((t) => /roon|album_links/i.test(t)), []);
  for (const t of ['plays', 'moods', 'sellers', 'price_checks']) assert.ok(tables.includes(t), `missing ${t}`);
  db.close();
});
