import Database from 'better-sqlite3';
import fs from 'node:fs';
import { config } from './config.js';

/**
 * Migrations run in order; PRAGMA user_version records how many have applied.
 * Only ever append to this list.
 */
const migrations: string[] = [
  `
  -- One row per Discogs release (shared by collection and want list).
  CREATE TABLE releases (
    release_id      INTEGER PRIMARY KEY,
    master_id       INTEGER,
    title           TEXT NOT NULL,
    artist          TEXT NOT NULL,          -- display string, e.g. "Tatsuro Yamashita"
    artists_json    TEXT NOT NULL,          -- [{id,name,anv,join}]
    year            INTEGER,                -- 0/NULL when unknown
    labels_json     TEXT NOT NULL,          -- [{id,name,catno}]
    label           TEXT,                   -- first label name
    catno           TEXT,                   -- first catalogue number
    formats_json    TEXT NOT NULL,          -- [{name,qty,text,descriptions}]
    format_notes    TEXT,                   -- e.g. "LP, Album, Reissue, 180g"
    genres_json     TEXT NOT NULL DEFAULT '[]',
    styles_json     TEXT NOT NULL DEFAULT '[]',
    thumb_url       TEXT,
    cover_url       TEXT,
    cover_file      TEXT,                   -- file name under data/covers when cached
    -- From GET /releases/{id}; NULL until the detail backfill reaches it.
    country         TEXT,
    released        TEXT,
    release_notes   TEXT,
    identifiers_json TEXT,
    tracklist_json  TEXT,
    detail_fetched_at TEXT,
    updated_at      TEXT NOT NULL
  );

  -- Collection instances (a release owned twice has two rows).
  CREATE TABLE collection_items (
    instance_id   INTEGER PRIMARY KEY,
    release_id    INTEGER NOT NULL REFERENCES releases(release_id),
    folder_id     INTEGER NOT NULL,
    date_added    TEXT NOT NULL,
    rating        INTEGER NOT NULL DEFAULT 0,
    notes_json    TEXT,
    last_seen_sync INTEGER NOT NULL
  );
  CREATE INDEX collection_release ON collection_items(release_id);
  CREATE INDEX collection_added ON collection_items(date_added);

  CREATE TABLE want_items (
    release_id    INTEGER PRIMARY KEY REFERENCES releases(release_id),
    date_added    TEXT NOT NULL,
    rating        INTEGER NOT NULL DEFAULT 0,
    notes         TEXT,
    last_seen_sync INTEGER NOT NULL
  );

  CREATE TABLE sync_runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL,              -- collection | wants | details | covers
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    status      TEXT NOT NULL,              -- running | ok | error
    items       INTEGER,
    remote_total INTEGER,
    added       INTEGER,
    removed     INTEGER,
    error       TEXT
  );
  CREATE INDEX sync_runs_kind ON sync_runs(kind, id);
  `,
  `
  -- Albums seen in the Roon library. Roon has no stable album id in its API,
  -- so an album is identified by title + artist + image key (which separates
  -- two copies of the same album). Rows are never deleted, only marked missing,
  -- so match decisions survive a copy briefly leaving the library.
  CREATE TABLE roon_albums (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    title         TEXT NOT NULL,
    artist        TEXT NOT NULL,
    image_key     TEXT NOT NULL DEFAULT '',
    norm_title    TEXT NOT NULL,
    norm_artist   TEXT NOT NULL,
    first_seen    TEXT NOT NULL,
    last_seen_scan INTEGER NOT NULL,
    missing       INTEGER NOT NULL DEFAULT 0,
    UNIQUE (title, artist, image_key)
  );

  -- Discogs release <-> Roon album. status:
  --   auto      score >= 0.9, linked by the matcher
  --   pending   0.75..0.9, waiting in the review queue
  --   accepted  confirmed from the review queue
  --   rejected  turned down; the matcher never proposes it again
  --   manual    linked by hand
  -- The matcher only ever inserts new rows or rescores auto/pending ones.
  CREATE TABLE album_links (
    release_id    INTEGER NOT NULL REFERENCES releases(release_id),
    roon_album_id INTEGER NOT NULL REFERENCES roon_albums(id),
    score         REAL NOT NULL,
    status        TEXT NOT NULL,
    preferred     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    decided_at    TEXT,
    PRIMARY KEY (release_id, roon_album_id)
  );
  CREATE INDEX album_links_status ON album_links(status);

  -- Vinyl plays, logged only by the "Spinning it" button.
  CREATE TABLE plays (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id  INTEGER NOT NULL REFERENCES releases(release_id),
    played_at   TEXT NOT NULL
  );
  CREATE INDEX plays_release ON plays(release_id, played_at);

  -- Saved Spin Next filter sets ("moods").
  CREATE TABLE moods (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    filters_json TEXT NOT NULL,
    sort        INTEGER NOT NULL DEFAULT 0
  );
  INSERT INTO moods (name, filters_json, sort) VALUES
    ('City pop night', '{"styles":["City Pop"]}', 1),
    ('Classic rap', '{"genres":["Hip Hop"],"decades":[1980,1990]}', 2),
    ('Late-night jazz', '{"genres":["Jazz"]}', 3);
  `,
  `
  -- Console-only want-list settings (tiers are not stored in Discogs).
  CREATE TABLE want_settings (
    release_id  INTEGER PRIMARY KEY REFERENCES releases(release_id),
    tier        TEXT,                       -- essential | high | when_ready | NULL (unsorted)
    ceiling     REAL,                       -- in DISCOGS_CURRENCY; NULL = no alert
    updated_at  TEXT NOT NULL
  );

  -- One row per marketplace check of a release.
  CREATE TABLE price_checks (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id    INTEGER NOT NULL REFERENCES releases(release_id),
    checked_at    TEXT NOT NULL,
    lowest        REAL,                     -- NULL when nothing is for sale
    currency      TEXT NOT NULL,
    num_for_sale  INTEGER NOT NULL,
    blocked       INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX price_checks_release ON price_checks(release_id, checked_at);

  -- Lowest price at or under the ceiling.
  CREATE TABLE price_alerts (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    release_id    INTEGER NOT NULL REFERENCES releases(release_id),
    created_at    TEXT NOT NULL,
    price         REAL NOT NULL,
    ceiling       REAL NOT NULL,
    currency      TEXT NOT NULL,
    num_for_sale  INTEGER NOT NULL,
    seen_at       TEXT,
    pushed_at     TEXT,
    push_error    TEXT
  );
  CREATE INDEX price_alerts_release ON price_alerts(release_id, id);
  `,
  `
  -- Curated Discogs sellers. Seeded once from seed/sellers.json, then edited in
  -- the console. Live stats (rating, count for sale) come from GET /users/{name}.
  CREATE TABLE sellers (
    username        TEXT PRIMARY KEY COLLATE NOCASE,
    display_name    TEXT,
    tier            TEXT NOT NULL,            -- go_to | local | specialist | excluded
    rank            INTEGER,
    role            TEXT,                     -- e.g. runner_up
    specialty       TEXT,
    location        TEXT,                     -- as curated ("City, ST")
    local           INTEGER NOT NULL DEFAULT 0,
    stock_profile   TEXT,
    shipping_json   TEXT NOT NULL DEFAULT '{}', -- {model, us_flat_usd, us_first_item_usd, additional_item_usd, free_over_usd, ...}
    genres_json     TEXT,                     -- seed snapshot facet counts
    styles_json     TEXT,
    best_for_json   TEXT NOT NULL DEFAULT '[]',
    caveats_json    TEXT NOT NULL DEFAULT '[]',
    notes           TEXT,
    excluded_reason TEXT,
    seed_vinyl_listed INTEGER,
    seed_date       TEXT,
    -- Live, from the API
    discogs_location TEXT,
    rating_pct      REAL,
    rating_count    INTEGER,
    num_for_sale    INTEGER,                  -- all formats
    synced_at       TEXT,
    sync_error      TEXT,
    inventory_mode  TEXT,                     -- full | search (chosen from num_for_sale)
    inventory_synced_at TEXT,
    inventory_error TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
  );

  -- Curated-seller listings that match a want: the exact pressing, or another
  -- pressing of the same album. One row per (listing, want).
  CREATE TABLE seller_listings (
    listing_id      INTEGER NOT NULL,
    want_release_id INTEGER NOT NULL REFERENCES releases(release_id) ON DELETE CASCADE,
    seller          TEXT NOT NULL COLLATE NOCASE REFERENCES sellers(username) ON DELETE CASCADE,
    release_id      INTEGER NOT NULL,         -- the listing's own release
    exact           INTEGER NOT NULL,
    score           REAL NOT NULL,
    description     TEXT NOT NULL,            -- "Rush - Moving Pictures (LP, Album, RE)"
    format          TEXT,
    year            INTEGER,
    condition       TEXT,
    sleeve_condition TEXT,
    comments        TEXT,
    price           REAL NOT NULL,
    currency        TEXT NOT NULL,
    shipping        REAL,                     -- Discogs' shipping quote for one item to you
    ships_from      TEXT,
    posted          TEXT,
    uri             TEXT,
    thumb           TEXT,
    first_seen      TEXT NOT NULL,
    last_seen       TEXT NOT NULL,
    PRIMARY KEY (listing_id, want_release_id)
  );
  CREATE INDEX seller_listings_want ON seller_listings(want_release_id);
  CREATE INDEX seller_listings_seller ON seller_listings(seller);
  `,
];

export type DB = Database.Database;

export function openDb(path = config.dbPath): DB {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(db: DB) {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let i = current; i < migrations.length; i++) {
    db.transaction(() => {
      db.exec(migrations[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
  // Any run left "running" by a crash is not running any more.
  db.prepare(`UPDATE sync_runs SET status='error', error='interrupted', finished_at=? WHERE status='running'`).run(
    new Date().toISOString(),
  );
}
