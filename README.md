# Collector Console

Self-hosted console joining the Discogs vinyl collection with the Roon library.
See the project brief for scope. **Current state: phase 5 (always-on on the Mac Mini).** See [DEPLOY.md](DEPLOY.md) for moving it and running it as a service.

## Setup

Node 24 LTS (Homebrew `node@24`, keg-only):

```bash
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
npm install
```

Put a Discogs personal access token in `.env` (copied from `.env.example`;
`.env` and `data/` are git-ignored). Generate one at
https://www.discogs.com/settings/developers.

## Commands

| Command | What it does |
| --- | --- |
| `npm run sync` | One full sync, then prints local vs Discogs collection counts. `-- --details=50` caps the slow pressing-details backfill. |
| `npm run dev` | API server on :4390 with auto-reload; schedules a sync every `DISCOGS_SYNC_INTERVAL_HOURS`. |
| `npm run dev:web` | Vite dev server on :5173 (proxies `/api` and `/covers` to :4390). |
| `npm run build` / `npm start` | Production build; the server then serves the page itself on :4390. |
| `npm test` | Sync, matching, Spin Next and alert tests (no network). |
| `./scripts/install-service.sh` | Install as a launchd daemon (always on, survives reboots). |
| `./scripts/update.sh` | `git pull`, rebuild, restart the service. |
| `./scripts/export-data.sh` | Package `data/` and `.env` for moving to another Mac. |

## How the sync works

1. **Collection** (folder 0, 100 per page) and **want list** are pulled in full; local rows not seen in a completed pull are removed.
2. **Covers** are downloaded once to `data/covers/<release_id>.jpg`.
3. **Pressing details** (country, release date, identifiers, tracklist) need one `/releases/{id}` call each, so they backfill gradually, newest additions first, and are never re-fetched.

Every API call goes through one queue: ≥1.15 s apart (at most 53 a minute), with the `X-Discogs-Ratelimit-*` headers read on each response and 429/5xx retried with back-off.

## Roon

The server registers as a Roon extension and finds the Core on the local network.
First run: enable **Collector Console** in Roon > Settings > Extensions. The pairing
token is kept in `data/roon-state.json`.

On macOS the process running the server needs **Local Network** access
(System Settings > Privacy & Security > Local Network); without it every LAN
connection fails with "No route to host" and Roon is never found.

Live state and controls travel over the `/ws` WebSocket; album art is served from
`/api/roon/image/<key>` and cached in `data/roon-images/`.

## Matching and Spin Next

The Roon library is scanned when Roon pairs and every 6 hours; matching re-runs after
each scan and each Discogs sync. Titles are normalised (case, accents, leading "The",
edition suffixes, Roman numerals) and scored: >= 0.9 links automatically, 0.75-0.9 goes
to the Review tab. Accepted, rejected and hand-made links are never overwritten.
Roon's API does not expose file resolution, so Play in Roon orders copies by the
Prefer flag, then titles that mention hi-res, then match score.

Spin Next skips records spun in the last 14 days, weights the rest by time since
the last spin (never spun counts as a year), triples records added in the last 30
days, and leaves out whatever is playing in Roon and its artist. Plays are logged
only by "Spinning it".

## Price watch

Every `PRICE_CHECK_INTERVAL_HOURS` the console reads Discogs marketplace stats
(lowest asking price across all conditions, copies for sale) for each want-list
release and stores it in `price_checks`. When the lowest price is at or under the
release's ceiling it records an alert and pushes it to ntfy.sh (`NTFY_TOPIC`) as
JSON, linking to the US listings sorted by price. If a curated seller has a copy,
the alert names the cheapest one (delivered price) and adds a button for it. A copy
that stays under the ceiling alerts once; a lower price or a new ceiling alerts again. Subscribe to the topic
in the ntfy app; anyone who knows the topic name can read the alerts.

## Curated sellers

A registry of trusted Discogs sellers (Sellers tab), seeded once from
`seed/sellers.json` on first start and edited in the console after that (add by
username, remove, re-tier, shipping model, best-for, caveats, notes). Tiers: go-to,
local, specialist, excluded.

Every `SELLER_SYNC_INTERVAL_HOURS` (default 24) the console:

1. Reads each seller's profile (`/users/{name}`): rating %, number of ratings,
   number for sale (all formats).
2. Matches their stock against the want list. Discogs serves only the first 100
   pages (10,000 listings) of another user's inventory, so:
   - sellers with 10,000 listings or fewer: the whole inventory is read;
   - bigger sellers: one inventory search (`q=artist title`) per want.
   Only vinyl, for sale, shipping from the US. A listing matches the exact pressing
   (same release id) or another pressing of the same album (title and artist score
   >= 0.9, the Roon matcher's bar). Matches not seen again are removed once a
   seller's pass completes.

Landed cost = price + Discogs' shipping quote for one item to you (falling back to
the curated figures). For several records from one seller the curated model
decides: flat rate once (`flat_unlimited`), first item plus a per-extra charge
(`per_order`), or every item's quote (`per_item`, an estimate), and free over
`free_over_usd`. Offers rank by landed cost, then tier (local wins within 50c),
then rating. The want list's By seller view shows the basket each seller can fill.

Vinyl counts, genre and style facets in the seed are a snapshot: the API has no
facet counts, so they are shown as such and not refreshed.

## Decisions

Answers to the brief's open questions, as they are settled:

- Spin Next moods: both. Three presets (City pop night, Classic rap, Late-night jazz) plus moods saved from the filter chips.
- Want-list tiers (Essential, High Priority, When Ready) live only in the console's database, not in Discogs notes or ratings.
- Price watch uses the single lowest asking price from marketplace stats (all conditions). No per-grade price suggestions, so Discogs seller settings stay empty.

## Layout

```
server/config.ts         .env → config
server/db.ts             SQLite schema + migrations (PRAGMA user_version)
server/discogs/client.ts throttled Discogs client
server/discogs/sync.ts   collection / wants / covers / details jobs
server/scheduler.ts      periodic sync
server/roon/roon.ts      Roon pairing, zones, transport, volume, images
server/roon/library.ts   Roon album scan and Play Now
server/match/            name normalisation, scoring, matcher
server/spin.ts           weighted Spin Next pick and play log
server/prices.ts         marketplace checks, alert rule, ntfy push
server/sellers/          curated seller registry, inventory matching, landed cost
seed/sellers.json        first-run seller registry
server/routes/           matching, review, Spin Next, plays API
server/index.ts          Fastify API + static files
scripts/                 service install/update/uninstall, data export
web/                     Svelte front end
```
