# Collector Console

A self-hosted companion for your [Discogs](https://www.discogs.com) vinyl collection. It runs on your
own computer, reads your collection and want list from Discogs, and gives you:

- **Spin Next**: "what should I play?" picks from your shelves, favouring records you haven't
  played in a while and new arrivals, with genre, style and decade filters and saved moods.
- **Collection**: a fast, cover-first browser with filters, built for an iPad on the couch.
- **Want list with a price watch**: the lowest asking price for every want, a 90-day price history,
  and an alert (optionally pushed to your phone) when something drops to or under the price you set.
- **Curated sellers**: a short list of stores you trust, matched against your want list, with the
  delivered price (record plus shipping) and what a combined order from one store would cost.

Everything is shown in your own currency.

**Read-only.** Collector Console only reads from Discogs. It never buys anything, messages sellers or
changes your Discogs account. **Your data stays with you:** your token, collection and settings live
in one database on your own machine.

Data provided by Discogs. Collector Console is not affiliated with or endorsed by Discogs.

## What you need

- A Discogs account and a **personal access token** (free): go to
  [Discogs › Settings › Developers](https://www.discogs.com/settings/developers) and click
  **Generate new token**. You'll paste it into the app on first run.
- One of:
  - [Docker](https://docs.docker.com/get-docker/) (any OS), or
  - [Node.js 24](https://nodejs.org) on macOS or Linux.

## Install with Docker

```bash
git clone https://github.com/bikingshaun/collector-console.git
cd collector-console
docker compose up -d
```

Open **http://localhost:4390**, paste your token, and the first sync starts. Your data is kept in the
`collector-data` Docker volume, so it survives updates.

Update later with `git pull && docker compose up -d --build`.

## Install with Node

```bash
git clone https://github.com/bikingshaun/collector-console.git
cd collector-console
npm ci
npm run build
npm start
```

Open **http://localhost:4390** and paste your token. Data is kept in `./data`.

**On a Mac you want always on** (starts at boot, restarts if it crashes):

```bash
./scripts/install-service.sh
```

It asks for your password to install a launchd service. Logs go to
`~/Library/Logs/collectorconsole/`. `./scripts/update.sh` pulls, rebuilds and restarts it, and
`./scripts/uninstall-service.sh` removes it (your data stays).

## The first sync takes a while

Discogs allows about 50 requests a minute, and each record's pressing details (country, release date,
tracklist) need a request of their own. The app shows an estimate before it starts and a progress bar
while it runs: roughly **7 minutes for 300 records and 45 minutes for 2,000**. Your collection and
want list appear within the first minute or two; pressing details and covers fill in after. You can
close the page: syncing carries on in the background. Later syncs only fetch what's new.

## Settings

The **Settings** tab covers your currency, the country you buy from, which curated sellers to match,
the sync and price-check schedules, and optional push alerts.

- **Country:** set it to match the shipping address on your Discogs account. Discogs' shipping quotes
  are always for that address.
- **Push alerts:** price alerts can go to your phone through [ntfy](https://ntfy.sh). Pick a topic
  name in Settings and subscribe to it in the ntfy app. Topics are public, so anyone who knows the name
  can read your alerts: make it hard to guess.

Settings can also be fixed with environment variables (a `.env` file, or `environment:` in
`compose.yaml`); anything set there shows as locked in the app. See [.env.example](.env.example).

## Keep it private

Collector Console has **no login**. Anyone who can open it can change its settings, replace the
token or trigger syncs (they can't read your token). That's why it only listens on this computer
(`localhost`) by default.

To use it from a phone or tablet, the safest way is a private network such as
[Tailscale](https://tailscale.com) (for example `tailscale serve 4390`). Opening it to your home Wi-Fi
works too, by setting `HOST=0.0.0.0` (Node) or changing the port line in `compose.yaml` to
`"4390:4390"` (Docker), but then anyone on that network can use it. Never expose it to the internet.

## How it works

**Sync.** The collection and want list are pulled in full, 100 items per request; records no longer on
Discogs are removed. Covers are downloaded once. Pressing details need one request per release, so
they backfill newest first and are never fetched twice. Every request goes through one queue, at
least 1.15 s apart, reading Discogs' rate-limit headers and retrying when Discogs is busy.

**Spin Next** skips records played in the last 14 days, weights the rest by time since the last play
(never played counts as a year) and triples records added in the last 30 days. Plays are logged only
when you press "Spinning it".

**Price watch.** On a schedule (every 6 hours by default) the app reads the lowest asking price and the
number of copies for sale for each want, in your currency. When the lowest price is at or under the
ceiling you set, it records an alert, once per price drop. A ceiling remembers the currency it was set
in and is never compared with prices in another currency.

**Curated sellers.** A fresh install starts with nine large, well-rated stores (in the US, UK, Germany
and Japan) that ship to the US; add your own by Discogs username, and remove or re-tier any of them.
Once a day the app matches each store's stock against your want list: the exact pressing, or another
pressing of the same album (vinyl only, singles only for singles). Discogs serves at most 10,000 of
another user's listings, so bigger stores are searched once per want instead. By default a store
counts if it ships to you: from your own country, or from abroad with a Discogs shipping quote to your
address. Prices in other currencies are converted at Discogs' own rate.

Delivered price is the listing price plus Discogs' shipping quote (or the store's published rate).
For several records from one store, the store's shipping model decides: one flat charge, first item
plus a per-extra charge, or every item's quote, and free shipping over a threshold.

## Development

| Command | What it does |
| --- | --- |
| `npm run dev` | API server on :4390 with auto-reload |
| `npm run dev:web` | Vite dev server on :5173 (proxies the API to :4390) |
| `npm test` | All tests (no network, no token needed) |
| `npm run typecheck` | TypeScript check |
| `npm run sync` | One sync from the command line, then local vs Discogs counts |
| `node scripts/check-licenses.mjs` | Check every dependency's licence |

`npm install` also turns on a pre-commit hook that blocks commits containing a Discogs token or your
`.env` values. The spec is [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md).

```
server/index.ts          API, live updates, setup and settings routes
server/settings.ts       account, token store, settings, Discogs connection
server/discogs/          rate-limited, read-only client; sync with estimate and progress
server/spin.ts           Spin Next
server/prices.ts         price watch and ntfy alerts
server/sellers/          curated sellers: registry, matching, currency conversion, delivered cost
server/db.ts             SQLite schema and migrations
seed/sellers.json        default curated sellers
web/src/                 Svelte front end
```

## License

[MIT](LICENSE). Collector Console uses the [Discogs API](https://www.discogs.com/developers) and
follows its terms: it identifies itself to Discogs, stays within the rate limit and never scrapes the
Discogs website.
