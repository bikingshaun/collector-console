# Collector Console: acceptance criteria

Collector Console is the Roon-free, shareable version of a personal vinyl console (the personal
build, "Collector Console+", lives in a separate repo and is never changed by work here). Anyone
with a Discogs account runs it on their own machine with their own personal access token.

How each criterion is checked: `[auto]` test in `npm test`, `[CI]` GitHub Actions check,
`[manual]` walk-through by the owner. Add or edit criteria freely; give new ones the next ID in
their section.


### A. Collector Console+ stays untouched
- **A1** Given the build work is done, then the Mini's repo (`~/Developer/collector-console`), its
  `data/`, `.env`, launchd service and Tailscale URL have no changes made by this project
  (`git status` clean, same HEAD as before unless the owner commits). `[manual]`
- **A2** The new app never runs against `~/Developer/collector-console/data`; it has its own data
  folder and port (default 4390), so both can run on the Mini at once. `[manual]`
- **A3** Collector Console+ keeps working (now playing, Spin Next, price alerts) during and after the
  build. `[manual]`

### B. Secrets never reach GitHub
- **B1** The new repo is created from a file snapshot, not from git history: `git log` in it starts at
  the first Collector Console commit. `[manual]`
- **B2** No file in the repo contains a Discogs token, an ntfy topic, personal defaults (the owner's Discogs username as a default, home city, local-shop notes) or a
  Tailscale hostname. (The GitHub handle in LICENSE and repo links is fine.) A CI secret scan (gitleaks) fails the build if a token-shaped string appears in
  any commit. `[CI]`
- **B3** A pre-commit hook in the repo runs the same scan locally and blocks the commit. `[manual]`
- **B4** `.gitignore` covers `.env*` (except `.env.example`), `data/`, `*.db*`. `[auto]`
- **B5** The token is never returned by any API route (`/api/settings` returns `tokenSet: true` and the
  last 4 characters only), never written to logs, never sent anywhere but `api.discogs.com`. `[auto]`
- **B6** `.env.example` has empty `DISCOGS_TOKEN` and no username default. `[auto]`

### C. Roon removed, everything else kept
- **C1** No `roon` dependency in `package.json`, no `server/roon/`, no `/ws` Roon state, no Now
  Playing bar, no Review (Roon match) tab, no Digital copies / Play in Roon. `[auto]` (grep test)
- **C2** `server/match/` keeps `normalize` + `scorePair` (used by seller matching); Roon matching code
  and tables are gone (the schema never creates them). `[auto]`
- **C3** Spin Next works without Roon: weighting, 14-day skip, new-arrival boost, moods/presets,
  "Spinning it" log. No now-playing exclusion. Existing spin tests pass minus Roon cases. `[auto]`
- **C4** Collection, want list (tiers, ceilings, views), price watch + optional ntfy, curated sellers
  and landed cost behave as in Collector Console+. Existing sync/prices/sellers tests pass. `[auto]`

### D. First run and setup (any Discogs user)
- **D1** Given a fresh install with no token, when the user opens the app, then a setup screen asks
  for a Discogs personal access token, with a link to discogs.com/settings/developers. `[manual]`
- **D2** When a valid token is saved, the app reads the username, currency and country from Discogs
  (`/oauth/identity`, `/users/{name}`) — the user does not type them. `[auto]` with mocked API
- **D3** An invalid/revoked token shows a clear error and the setup screen, not a crash or empty
  lists. `[auto]`
- **D4** After setup, the first sync starts and shows progress (collection count, wants count,
  details backfill). A 2,000-record collection syncs without hitting a 429 that isn't retried. `[auto]`
  for rate limit, `[manual]` for progress
- **D4a — sync time is expected, not a failure.** Before the first sync starts, the app reads the
  collection and want-list totals (one call each) and shows an estimate, e.g. "About 2,140 records →
  roughly 45 minutes for the full first sync (Discogs allows ~50 requests a minute)". During the sync
  it shows a progress bar, items done / total, elapsed time and an updating ETA, plus "You can close
  this page; syncing continues in the background". `[manual]`
- **D4b** The estimate comes from one pure function (counts × calls per item × throttle interval)
  and is within ±25% of a simulated run on a fixture of 2,000 records. `[auto]`
- **D4c** Collection and want list are usable as soon as their list pages arrive (minutes); the slow
  pressing-details backfill is labelled as such ("Pressing details: 640 / 2,140, about 29 min left")
  and never blocks the UI. `[auto]` + `[manual]`
- **D4d** If progress stalls (no completed call for 2 minutes, e.g. Discogs down or rate-limited), the
  status says so with the reason and that it will retry, instead of a spinner that looks hung. Later
  syncs show "Last synced …" and a short estimate for new items only. `[auto]`
- **D5** Settings screen: change token, currency, ships-from/ships-to country, sync/price intervals,
  ntfy topic (optional, with a warning that topics are public). `[manual]`
- **D6** Works with an empty collection and/or empty want list (empty states, no errors). `[auto]`
- **D7** Settings live in the database (data folder), not only in `.env`; env vars still override
  for headless/Docker use. `[auto]`

### E. Discogs integration rules
- **E1** Read-only: the Discogs client only sends `GET`. Any non-GET request throws. `[auto]`
- **E2** Rate limit ≥1.15 s/call, honours `X-Discogs-Ratelimit-*`, retries 429/5xx with back-off
  (existing behaviour, keep the tests). `[auto]`
- **E3** User-Agent is `CollectorConsole/<version> +<repo URL>` (no personal data). `[auto]`
- **E4** No page scraping; every Discogs data source is the API. `[auto]` (grep test for
  `www.discogs.com` fetches)
- **E5** The UI shows "Data provided by Discogs" attribution and links records back to Discogs, per
  the Discogs API terms. `[manual]`
- **E6** Inventory paging cap (100 pages) handled: big sellers searched per want. `[auto]` (existing)

### F. Curated sellers for everyone
- **F0 — local currency.** When Discogs reports the user's currency (`curr_abbr` on their profile),
  every price — want-list ceilings, marketplace lowest price, seller listings, shipping, landed cost,
  ntfy alerts — is shown and compared in that currency (Discogs' `curr_abbr` parameter does the
  conversion). If the currency is unknown, USD is used and Settings lets the user change it.
  Changing currency re-fetches prices; ceilings are stored with their currency so they are never
  silently compared across currencies. `[auto]`
- **F1** Fresh install seeds a small default list (5–8) of global stores that ship to the US. The
  owner approves the list; each is verified via the API (has vinyl for sale) before shipping. Their
  prices are shown in the user's currency (F0). Seed contains no personal notes. `[manual]` +
  `[auto]` seed-shape test
- **F2** Users add a seller by Discogs username (validated via `/users/{name}`), remove, re-tier,
  edit shipping model. Removed defaults stay removed after restart/upgrade. `[auto]`
- **F3** Matching uses the user's settings, not a hard-coded US: by default any curated seller that
  ships to the user (their own country, or abroad with a Discogs shipping quote to their address),
  or optionally only sellers in their country. Discogs links follow the same choice. `[auto]`
- **F4** Landed cost uses Discogs' shipping quote for the token owner when present, else the curated
  model (unchanged). `[auto]` (existing)

### G. Sharing and install
- **G1** README for strangers: what it is, screenshots, 5-minute install (Docker and Node), how to get
  a token, privacy note (data stays on your machine), license. `[manual]`
- **G2** `docker compose up` with a mounted data volume gives a working app at
  `http://localhost:4390`. `[manual]`
- **G3** `npm install && npm run build && npm start` works on macOS and Linux with Node 24. `[CI]`
- **G4** CI on every push/PR: typecheck, tests, build, secret scan. `[CI]`
- **G5** `LICENSE` holds the **MIT** license, the README names it, and a CI check
  (`scripts/check-licenses.mjs`) confirms every dependency's licence is allowed: permissive ones
  (MIT, ISC, BSD, Apache-2.0, Blue Oak, 0BSD) for anything shipped, plus MPL-2.0 for build-only tools. `[CI]`
- **G6** No login is built in; README says to keep it on a private network (or behind Tailscale) and
  binds to `127.0.0.1` by default. `[manual]`

### H. UI
- **H1** Works on iPad, iPhone and desktop widths; touch targets ≥44px; keeps the hi-fi faceplate
  look. `[manual]`
- **H2** Tabs: Spin Next, Collection, Want list, Sellers, Settings. `[manual]`
- **H3** App name/icon say "Collector Console" (manifest, title, header). `[auto]`

### I. Ready for a hosted version later (shape only, nothing hosted built)
- **I1** All Discogs calls go through one client created per account (token + username passed in), no
  module-level globals reading the token. `[auto]`
- **I2** Account-scoped tables carry an `account_id` (always 1 in self-hosted). `[auto]`
- **I3** Token storage sits behind one small interface so OAuth tokens could replace it. `[manual]`
  (code review)

