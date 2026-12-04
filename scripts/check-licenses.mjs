// Fails if any dependency's licence isn't on the allowlist (acceptance criterion G5).
// Reads package-lock.json, so it needs no extra packages and no network.
//   node scripts/check-licenses.mjs
import fs from 'node:fs';

// Shipped with the app: permissive licences only.
const RUNTIME = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense']);
// Build and test tools only (never shipped): file-level copyleft like MPL-2.0 is fine too.
const DEV = new Set([...RUNTIME, 'MPL-2.0']);

const ok = (lic, allowed) => {
  if (!lic) return false;
  // "(MIT OR Apache-2.0)": any allowed option will do.
  const options = String(lic).replace(/[()]/g, '').split(/\s+OR\s+/);
  return options.some((o) => o.split(/\s+AND\s+/).every((p) => allowed.has(p.trim())));
};

const lock = JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const bad = [];
const counts = {};
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (!path) continue; // the app itself
  const name = path.replace(/^.*node_modules\//, '');
  const allowed = pkg.dev ? DEV : RUNTIME;
  counts[pkg.license ?? 'none'] = (counts[pkg.license ?? 'none'] ?? 0) + 1;
  if (!ok(pkg.license, allowed)) bad.push(`${name}@${pkg.version}: ${pkg.license ?? 'no licence field'}${pkg.dev ? ' (dev)' : ''}`);
}
console.log('Licences:', Object.entries(counts).map(([l, n]) => `${l} ${n}`).join(', '));
if (bad.length) {
  console.error(`\n${bad.length} package(s) with a licence that isn't allowed:\n  ${bad.join('\n  ')}`);
  process.exit(1);
}
console.log('All dependency licences are allowed.');
