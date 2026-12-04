# Collector Console

Self-hosted console for your Discogs vinyl collection and want list: Spin Next picks, a want-list
price watch with optional alerts, and curated sellers with landed-cost matching. You run it on your
own machine with your own Discogs token; your data stays there. MIT licensed.

> Work in progress. The acceptance criteria in [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) are the spec;
> a full install guide (Docker and Node) comes with the packaging phase.

## Setup

Node 24 LTS (Homebrew `node@24`, keg-only):

```bash
export PATH=/opt/homebrew/opt/node@24/bin:$PATH
npm install
```

Then `npm run build && npm start` and open http://localhost:4390. The first screen asks for a
Discogs personal access token (generate one at https://www.discogs.com/settings/developers); the
app reads your username, currency and location from Discogs and starts the first sync, showing an
estimate and progress. A big collection takes a while the first time (Discogs allows about 50
requests a minute and each record's pressing details need one); later syncs only fetch what's new.

The token and settings are stored in `data/console.db` (readable only by your user, git-ignored).
A `.env` file is optional: values set there (see `.env.example`) override the Settings tab and show
there as locked, which suits Docker or headless installs.

## Commands

| Command | What it does |
| --- | --- |
| `npm run sync` | One full sync, then prints local vs Discogs collection counts. `-- --details=50` caps the slow pressing-details backfill. |
| `npm run dev` | API server on :4390 with auto-reload; schedules a sync every `DISCOGS_SYNC_INTERVAL_HOURS`. |
| `npm run dev:web` | Vite dev server on :5173 (proxies `/api` and `/covers` to :4390). |
| `npm run build` / `npm start` | Production build; the server then serves the page itself on :4390. |
| `npm test` | Sync, matching, Spin Next, sellers and alert tests (no network). |
| `./scripts/install-service.sh` | Install as a launchd daemon (always on, survives reboots). |
| `./scripts/update.sh` | `git pull`, rebuild, restart the service. |
| `./scripts/export-data.sh` | Package `data/` and `.env` for moving to another Mac. |

## How the sync works

1. **Collection** (folder 0, 100 per page) and **want list** are pulled in full; local rows not seen in a completed pull are removed.
2. **Covers** are downloaded once to `data/covers/<release_id>.jpg`.
3. **Pressing details** (country, release date, identifiers, tracklist) need one `/releases/{id}` call each, so they backfill gradually, newest additions first, and are never re-fetched.

Every API call goes through one queue: ≥1.15 s apart (at most 53 a minute), with the `X-Discogs-Ratelimit-*` headers read on each response and 429/5xx retried with back-off.

## Spin Next

Spin Next skips records spun in the last 14 days, weights the rest by time since
the last spin (never spun counts as a year), triples records added in the last 30
days,. Plays are logged only by "Spinning it".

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
   >= 0.9). Matches not seen again are removed once a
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

Design decisions so far:

- Spin Next moods: three presets (Late-night jazz, Soul & funk, Classic rap) plus moods saved from the filter chips.
- Want-list tiers (Essential, High Priority, When Ready) live only in the console's database, not in Discogs notes or ratings.
- Price watch uses the single lowest asking price from marketplace stats (all conditions). No per-grade price suggestions, so Discogs seller settings stay empty.

## Layout

```
server/config.ts         .env → config
server/db.ts             SQLite schema + migrations (PRAGMA user_version)
server/discogs/client.ts throttled Discogs client
server/discogs/sync.ts   collection / wants / covers / details jobs
server/scheduler.ts      periodic sync
server/match/            name normalisation and album scoring (seller matching)
server/spin.ts           weighted Spin Next pick and play log
server/prices.ts         marketplace checks, alert rule, ntfy push
server/sellers/          curated seller registry, inventory matching, landed cost
seed/sellers.json        first-run seller registry
server/routes/           Spin Next, plays, wants, sellers API
server/index.ts          Fastify API + static files
scripts/                 service install/update/uninstall, data export
web/                     Svelte front end
```
