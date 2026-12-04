// Acceptance criteria B2, B4, B6: nothing personal or secret ships in the repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

test('B4: .gitignore keeps local config and data out of git', () => {
  const lines = read('.gitignore').split('\n').map((l) => l.trim());
  for (const entry of ['.env', '.env.*', '!.env.example', 'data/', '*.db', '*.db-*']) {
    assert.ok(lines.includes(entry), `.gitignore is missing ${entry}`);
  }
});

test('B6: .env.example has no token and no username default', () => {
  const env = Object.fromEntries(
    read('.env.example')
      .split('\n')
      .map((l) => l.replace(/^#\s*/, ''))
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
  assert.equal(env.DISCOGS_TOKEN ?? '', '');
  assert.equal(env.DISCOGS_USERNAME ?? '', '');
  assert.equal(env.NTFY_TOPIC ?? '', '');
});

test('B2: config has no personal username default', () => {
  assert.doesNotMatch(read('server/config.ts'), /DISCOGS_USERNAME[^\n]*\|\| '[^']+'/);
  assert.doesNotMatch(read('server/settings.ts'), /bikingshaun/i);
});

test('B2: seller seed carries no owner or home-base details', () => {
  const seed = JSON.parse(read('seed/sellers.json'));
  for (const key of ['owner_discogs_username', 'home_base']) assert.ok(!(key in seed), `seed has ${key}`);
  assert.ok(Array.isArray(seed.sellers));
});
