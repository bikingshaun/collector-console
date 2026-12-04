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

## Code map

Stack: Fastify + better-sqlite3 (TypeScript, ESM), Svelte 5 runes + Vite, `tsx --test`.
`server/discogs/` rate-limited client (≥1.15 s/call) + sync. `server/match/` normalize + `scorePair`.
`server/prices.ts` price watch. `server/spin.ts` Spin Next. `server/sellers/` curated sellers.
`server/db.ts` migrations (append only). `web/src/lib/` one component per view.

Keep this file current when a change adds a rule, command or gotcha.
