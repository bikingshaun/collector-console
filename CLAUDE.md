# Collector Console

A self-hosted console for any Discogs user: collection, want list, "Spin Next" picks, a want-list
price watch with optional ntfy alerts, and curated sellers with landed-cost matching. Each person runs
it on their own machine with their own Discogs personal access token. MIT licensed, public repo.

This is the Roon-free, shareable version of the owner's personal build, **Collector Console+**
(separate repo `collector-console-plus`, folder `~/Developer/collector-console`, running on the
owner's Mac Mini). **Never change Collector Console+, its folder, data, `.env` or launchd service
from work here.**

`docs/ACCEPTANCE.md` is the spec: every change should map to a criterion there, and its tests.

## Rules (from the owner, always apply)

- **No secrets or personal data in the repo, ever.** No Discogs token, ntfy topic, the owner's
  username as a default, home city, local-shop notes or Tailscale hostname. The pre-commit hook
  (`scripts/hooks/pre-commit`) and CI gitleaks scan enforce this; never bypass them (`--no-verify`).
- **Discogs is read-only.** The app only reads from the Discogs API. Anything that would buy, message
  a seller or change a Discogs account must be asked about first.
- Use the Discogs API with a personal access token. **No page scraping.**
- Commit only when asked. The CLI git has no GitHub login: commit locally, the owner pushes from
  GitHub Desktop.
- When testing on the Mini, use this folder's own `data/` and port 4390, never Collector Console+'s
  data; keep sync intervals long so both share the Discogs rate limit politely.

## Commands

Node 24 is keg-only Homebrew on the Mini: `export PATH=/opt/homebrew/opt/node@24/bin:$PATH`.

| Task | Command |
| --- | --- |
| Install (also enables the pre-commit hook) | `npm install` |
| Tests | `npm test` |
| Typecheck | `npm run typecheck` |
| Build | `npm run build` |
| Run | `npm start` (port 4390) |
| Licence check | `node scripts/check-licenses.mjs` |
| Docker (Docker Desktop is on the Mini; CLI at `~/.docker/bin`, add it to PATH) | `docker compose up -d` |
| Always-on service on a Mac (owner runs; asks for sudo) | `./scripts/install-service.sh` |

## Gotchas

- Settings and the Discogs token live in the `settings` table (`server/settings.ts`), not `.env`.
  Env vars only override; never read `process.env` for them outside `config.ts`/`settings.ts`.
- Every Discogs call goes through an account's client (`openAccount(db).discogs`); it only sends
  the token to `https://api.discogs.com`. Tests use `new RequestQueue(0)` for no rate-limit wait.
- Price and seller schedulers wait while a Discogs sync runs, so the sync estimate stays honest;
  when a sync finishes, `afterSyncJobs` in `index.ts` starts them if they're due.
- Prices are in the user's currency. Want-list stats use `curr_abbr`; seller inventories don't convert,
  so one listing per foreign currency is converted via `/marketplace/listings/{id}?curr_abbr=` and that
  rate reused (`rateFor` in `sellers/inventory.ts`). Ceilings store `ceiling_currency`.
- Discogs shipping quotes are always for the address on the token owner's Discogs account; the
  app's Country setting can't change them (it only decides what counts as "domestic").
- Default sellers (`seed/sellers.json`) import once per install (`sellers_seeded` setting).
- The service is `local.collectorconsole` (plist and `/etc/newsyslog.d/local.collectorconsole.conf`),
  logs in `~/Library/Logs/collectorconsole/`. Collector Console+ uses `local.collector-console` and
  `collector-console.conf`: never reuse those names.
- Fake tokens in tests must be built at runtime (`'GoodToken'.repeat(4) + '1234'`): a 40-character
  literal next to "token" is blocked by the pre-commit hook and gitleaks.
- Test copy of a library: back up a `console.db` into a scratch `DATA_DIR` and run
  `node dist/server/index.js` with `PORT=4390` and long `*_INTERVAL_HOURS`. Without a real token,
  `DISCOGS_TOKEN=<fake> DISCOGS_USERNAME=tester` shows the connected UI (a sync will then fail
  and send you to setup, which is expected).

## Code map

Stack: Fastify + better-sqlite3 (TypeScript, ESM), Svelte 5 runes + Vite, `tsx --test`.
`server/discogs/` rate-limited client (≥1.15 s/call) + sync. `server/match/` normalize + `scorePair`.
`server/settings.ts` account, token, settings, setup. `server/prices.ts` price watch. `server/spin.ts` Spin Next. `server/sellers/` curated sellers.
`server/db.ts` migrations (append only). `web/src/lib/` one component per view.

Keep this file current when a change adds a rule, command or gotcha.
