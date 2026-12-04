import { createHash } from 'node:crypto';
import { config } from './config.js';
import type { DB } from './db.js';
import {
  createDiscogsClient,
  DiscogsError,
  sharedQueue,
  type DiscogsClient,
  type RequestQueue,
  type TokenStore,
} from './discogs/client.js';

/**
 * Per-account settings, kept in the database so the app can be set up from the
 * browser. Self-hosted installs have exactly one account (id 1); the account_id
 * column is there so a hosted version can hold many.
 */
export const ACCOUNT_ID = 1;

/** Currencies Discogs can price in (its curr_abbr values). */
export const CURRENCIES = ['USD', 'GBP', 'EUR', 'CAD', 'AUD', 'JPY', 'CHF', 'MXN', 'BRL', 'NZD', 'SEK', 'ZAR'] as const;

const DEFAULTS = {
  currency: 'USD',
  syncIntervalHours: 6,
  priceCheckIntervalHours: 6,
  sellerSyncIntervalHours: 24,
};

type Key =
  | 'discogs_token'
  | 'token_error'
  | 'username'
  | 'location'
  | 'country'
  | 'currency'
  | 'ntfy_topic'
  | 'sync_interval_hours'
  | 'price_interval_hours'
  | 'seller_interval_hours'
  | 'seller_ships_from'
  | 'sellers_seeded';

export function readSetting(db: DB, key: Key, account = ACCOUNT_ID): string | null {
  return (db.prepare(`SELECT value FROM settings WHERE account_id=? AND key=?`).pluck().get(account, key) as string | null) ?? null;
}

export function writeSetting(db: DB, key: Key, value: string | number | null, account = ACCOUNT_ID) {
  if (value === null || value === '') {
    db.prepare(`DELETE FROM settings WHERE account_id=? AND key=?`).run(account, key);
    return;
  }
  db.prepare(
    `INSERT INTO settings (account_id, key, value, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
  ).run(account, key, String(value), new Date().toISOString());
}

/* ---------- Token ---------- */

export interface AccountTokenStore extends TokenStore {
  set(token: string): void;
  clear(): void;
  /** 'env' when DISCOGS_TOKEN is set (the settings screen can't change it). */
  source(): 'env' | 'settings' | null;
}

/** The token lives in the account's settings, unless the environment provides one. */
export function dbTokenStore(db: DB, account = ACCOUNT_ID): AccountTokenStore {
  return {
    get: () => config.env.token ?? readSetting(db, 'discogs_token', account),
    set: (token) => writeSetting(db, 'discogs_token', token, account),
    clear: () => writeSetting(db, 'discogs_token', null, account),
    source: () => (config.env.token ? 'env' : readSetting(db, 'discogs_token', account) ? 'settings' : null),
  };
}

/* ---------- Effective settings ---------- */

export interface Settings {
  username: string | null;
  location: string | null;
  country: string | null;
  currency: string;
  ntfyTopic: string | null;
  syncIntervalHours: number;
  priceCheckIntervalHours: number;
  sellerSyncIntervalHours: number;
  /** Which curated-seller listings count: any that ship to you, or only ones in your country. */
  sellerShipsFrom: SellerShipsFrom;
}

export const SHIPS_FROM = ['anywhere', 'my_country'] as const;
export type SellerShipsFrom = (typeof SHIPS_FROM)[number];

const numSetting = (db: DB, key: Key) => {
  const v = Number(readSetting(db, key));
  return Number.isFinite(v) && v > 0 ? v : null;
};

/** Environment overrides win, then what was saved in the app, then defaults. */
export function getSettings(db: DB): Settings {
  const e = config.env;
  return {
    username: e.username ?? readSetting(db, 'username'),
    location: readSetting(db, 'location'),
    country: readSetting(db, 'country'),
    currency: e.currency ?? readSetting(db, 'currency') ?? DEFAULTS.currency,
    ntfyTopic: e.ntfyTopic ?? readSetting(db, 'ntfy_topic'),
    syncIntervalHours: e.syncIntervalHours ?? numSetting(db, 'sync_interval_hours') ?? DEFAULTS.syncIntervalHours,
    priceCheckIntervalHours: e.priceCheckIntervalHours ?? numSetting(db, 'price_interval_hours') ?? DEFAULTS.priceCheckIntervalHours,
    sellerSyncIntervalHours: e.sellerSyncIntervalHours ?? numSetting(db, 'seller_interval_hours') ?? DEFAULTS.sellerSyncIntervalHours,
    sellerShipsFrom: readSetting(db, 'seller_ships_from') === 'my_country' ? 'my_country' : 'anywhere',
  };
}

/** Fields set in the environment, which the settings screen shows as locked. */
export function lockedFields(): (keyof Settings | 'token')[] {
  const e = config.env;
  const out: (keyof Settings | 'token')[] = [];
  if (e.token) out.push('token');
  if (e.username) out.push('username');
  if (e.currency) out.push('currency');
  if (e.ntfyTopic) out.push('ntfyTopic');
  if (e.syncIntervalHours) out.push('syncIntervalHours');
  if (e.priceCheckIntervalHours) out.push('priceCheckIntervalHours');
  if (e.sellerSyncIntervalHours) out.push('sellerSyncIntervalHours');
  return out;
}

/** Short fingerprint of a token, so a "rejected" flag only applies to the token it was about. */
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 16);

/** The rejection message for the current token, if Discogs rejected this exact token. */
export function currentTokenError(db: DB): string | null {
  const raw = readSetting(db, 'token_error');
  const token = dbTokenStore(db).get();
  if (!raw || !token) return null;
  const [fp, ...msg] = raw.split('|');
  return fp === fingerprint(token) ? msg.join('|') : null;
}

/** What the browser may see. Never the token itself: only whether one is set and its last 4 characters. */
export function publicSettings(db: DB) {
  const tokens = dbTokenStore(db);
  const token = tokens.get();
  return {
    tokenSet: !!token,
    tokenLast4: token && token.length >= 12 ? token.slice(-4) : null,
    tokenSource: tokens.source(),
    tokenError: currentTokenError(db),
    needsSetup: !token || !!currentTokenError(db),
    ...getSettings(db),
    locked: lockedFields(),
    currencies: CURRENCIES,
  };
}

export interface SettingsPatch {
  currency?: string;
  country?: string | null;
  ntfyTopic?: string | null;
  syncIntervalHours?: number;
  priceCheckIntervalHours?: number;
  sellerSyncIntervalHours?: number;
  sellerShipsFrom?: string;
}

/** Save what the settings screen sends. Throws with a readable message on bad input. */
export function updateSettings(db: DB, p: SettingsPatch) {
  const locked = new Set<string>(lockedFields());
  for (const k of Object.keys(p)) if (locked.has(k)) throw new Error(`${k} is set in the environment (.env) and can't be changed here`);

  if (p.currency !== undefined) {
    if (!CURRENCIES.includes(p.currency as (typeof CURRENCIES)[number])) throw new Error(`Currency must be one of ${CURRENCIES.join(', ')}`);
    writeSetting(db, 'currency', p.currency);
  }
  if (p.country !== undefined) {
    const c = (p.country ?? '').trim();
    if (c.length > 64) throw new Error('Country name is too long');
    writeSetting(db, 'country', c || null);
  }
  if (p.ntfyTopic !== undefined) {
    const t = (p.ntfyTopic ?? '').trim();
    if (t && !/^[A-Za-z0-9_-]{1,64}$/.test(t)) throw new Error('An ntfy topic may only use letters, numbers, - and _');
    writeSetting(db, 'ntfy_topic', t || null);
  }
  const hours = (key: Key, v: number | undefined, label: string) => {
    if (v === undefined) return;
    if (!Number.isFinite(v) || v < 1 || v > 24 * 30) throw new Error(`${label} must be between 1 and 720 hours`);
    writeSetting(db, key, v);
  };
  hours('sync_interval_hours', p.syncIntervalHours, 'Sync interval');
  hours('price_interval_hours', p.priceCheckIntervalHours, 'Price check interval');
  hours('seller_interval_hours', p.sellerSyncIntervalHours, 'Seller refresh interval');
  if (p.sellerShipsFrom !== undefined) {
    if (!SHIPS_FROM.includes(p.sellerShipsFrom as SellerShipsFrom)) throw new Error(`Seller matching must be one of ${SHIPS_FROM.join(', ')}`);
    writeSetting(db, 'seller_ships_from', p.sellerShipsFrom);
  }
  return publicSettings(db);
}

/* ---------- Account ---------- */

export interface Account {
  id: number;
  db: DB;
  tokens: AccountTokenStore;
  discogs: DiscogsClient;
}

export function openAccount(db: DB, queue: RequestQueue = sharedQueue): Account {
  const tokens = dbTokenStore(db);
  return { id: ACCOUNT_ID, db, tokens, discogs: createDiscogsClient(tokens, queue) };
}

interface Identity {
  username: string;
}
interface Profile {
  username: string;
  location?: string;
  curr_abbr?: string;
}

const US_STATES = new Set(
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '),
);

/** Best guess at a country from Discogs' free-text location; the user can correct it in Settings. */
export function guessCountry(location: string | null | undefined): string | null {
  const last = (location ?? '').split(',').pop()?.trim() ?? '';
  if (!last) return null;
  // "Springfield, IL", "Austin, TX 78701": a two-letter US state written in capitals
  if (US_STATES.has(last.split(/\s+/)[0]) && /^[A-Z]{2}(\s+\d{5})?$/.test(last)) return 'United States';
  if (/^(usa|u\.s\.a?\.?|us|united states( of america)?|america)$/i.test(last)) return 'United States';
  // Discogs' own country names, as listings use them in ships_from.
  if (/^(uk|u\.k\.|england|scotland|wales|northern ireland|great britain|united kingdom)$/i.test(last)) return 'United Kingdom';
  return last;
}

export class TokenRejectedError extends Error {}

/** Remove everything synced for the previous Discogs user (a different account connected). */
export function resetLibrary(db: DB) {
  db.transaction(() => {
    for (const t of ['seller_listings', 'price_alerts', 'price_checks', 'want_settings', 'plays', 'want_items', 'collection_items', 'sync_runs']) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    db.prepare(`DELETE FROM releases`).run();
  })();
}

/**
 * Check a token with Discogs and save it with the account's username, location,
 * currency and (guessed) country. If it belongs to a different Discogs user than
 * before, the old user's synced data is cleared.
 */
export async function connectDiscogs(acct: Account, rawToken: string) {
  const token = rawToken.trim();
  if (!/^[A-Za-z0-9]{20,80}$/.test(token)) {
    throw new TokenRejectedError("That doesn't look like a Discogs personal access token (letters and numbers, about 40 long).");
  }
  const probe = createDiscogsClient({ get: () => token }, acct.discogs.queue);
  let identity: Identity;
  let profile: Profile;
  try {
    identity = await probe.get<Identity>('/oauth/identity');
    profile = await probe.get<Profile>(`/users/${encodeURIComponent(identity.username)}`);
  } catch (e) {
    if (e instanceof DiscogsError && (e.status === 401 || e.status === 403)) {
      throw new TokenRejectedError('Discogs did not accept that token. Check you copied all of it, or generate a new one.');
    }
    throw e;
  }
  const { db } = acct;
  const previous = readSetting(db, 'username');
  const changedAccount = !!previous && previous.toLowerCase() !== identity.username.toLowerCase();
  if (changedAccount) resetLibrary(db);

  db.transaction(() => {
    acct.tokens.set(token);
    writeSetting(db, 'token_error', null);
    writeSetting(db, 'username', identity.username);
    writeSetting(db, 'location', profile.location || null);
    if (profile.curr_abbr && CURRENCIES.includes(profile.curr_abbr as (typeof CURRENCIES)[number])) writeSetting(db, 'currency', profile.curr_abbr);
    if (changedAccount || !readSetting(db, 'country')) writeSetting(db, 'country', guessCountry(profile.location));
  })();
  return { username: identity.username, changedAccount };
}

/** With a token from the environment, look up the username once if it isn't known yet. */
export async function ensureIdentity(acct: Account, log: (m: string) => void) {
  if (!acct.tokens.get() || getSettings(acct.db).username) return;
  try {
    const id = await acct.discogs.get<Identity>('/oauth/identity');
    const profile = await acct.discogs.get<Profile>(`/users/${encodeURIComponent(id.username)}`);
    writeSetting(acct.db, 'username', id.username);
    writeSetting(acct.db, 'location', profile.location || null);
    if (!readSetting(acct.db, 'currency') && profile.curr_abbr) writeSetting(acct.db, 'currency', profile.curr_abbr);
    if (!readSetting(acct.db, 'country')) writeSetting(acct.db, 'country', guessCountry(profile.location));
    log(`[setup] token from environment belongs to ${id.username}`);
  } catch (e) {
    noteDiscogsFailure(acct.db, e);
    log(`[setup] could not look up the Discogs account: ${e instanceof Error ? e.message : e}`);
  }
}

/** A 401 from Discogs means the token was revoked or is wrong: send the user back to setup. */
export function noteDiscogsFailure(db: DB, e: unknown) {
  const token = dbTokenStore(db).get();
  if (token && e instanceof DiscogsError && e.status === 401) {
    writeSetting(db, 'token_error', `${fingerprint(token)}|Discogs stopped accepting your token (it may have been revoked). Paste a new one to carry on.`);
  }
}

/** Has a token, knows whose account it is, and Discogs hasn't rejected it. */
export function isConnected(acct: Account): boolean {
  return !!acct.tokens.get() && !!getSettings(acct.db).username && !currentTokenError(acct.db);
}
