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

test('G6: the app only listens on this computer by default, in Node and in Docker', async () => {
  delete process.env.HOST;
  const { config } = await import('../server/config.js');
  assert.equal(config.host, '127.0.0.1');
  // Docker: published on this computer only unless COLLECTOR_ADDRESS says otherwise.
  assert.match(read('compose.yaml'), /"\$\{COLLECTOR_ADDRESS:-127\.0\.0\.1\}:\$\{COLLECTOR_PORT:-4390\}:4390"/);
});

test('G2: the Docker image ships the default sellers and keeps data in a volume', () => {
  const docker = read('Dockerfile');
  assert.match(docker, /COPY --from=build \/app\/seed \.\/seed/);
  assert.match(docker, /DATA_DIR=\/data/);
  assert.match(docker, /USER node/);
  for (const secret of ['.env', 'data']) assert.ok(read('.dockerignore').split('\n').includes(secret), `.dockerignore misses ${secret}`);
});

test('H3: the app is called Collector Console everywhere a user sees its name', () => {
  assert.match(read('web/index.html'), /<title>Collector Console<\/title>/);
  assert.match(read('web/index.html'), /apple-mobile-web-app-title" content="Collector"/);
  const manifest = JSON.parse(read('web/public/manifest.webmanifest'));
  assert.equal(manifest.name, 'Collector Console');
  assert.equal(manifest.short_name, 'Collector');
  assert.ok(manifest.icons.some((i: { src: string }) => i.src === '/apple-touch-icon.png'));
  assert.match(read('web/src/App.svelte'), /Collector<br \/>Console/);
  for (const f of ['web/index.html', 'web/public/manifest.webmanifest', 'web/src/App.svelte']) {
    assert.doesNotMatch(read(f), /Collector Console\+|Console\+/, `${f} uses the personal build's name`);
  }
});

test('G2: Docker data keeps one name whatever the folder is called, and .env cannot move it', () => {
  const compose = read('compose.yaml');
  assert.match(compose, /^name: collector-console$/m);
  assert.match(compose, /name: collector-console-data/);
  // environment wins over env_file, so a Node-style DATA_DIR/PORT in .env can't break the container.
  assert.match(compose, /environment:\s+PORT: "4390"\s+HOST: 0\.0\.0\.0\s+DATA_DIR: \/data/);
  assert.match(compose, /path: \.env\s+required: false/);
});
