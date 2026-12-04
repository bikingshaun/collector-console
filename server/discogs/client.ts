import { config } from '../config.js';

const API_HOST = 'api.discogs.com';
const API = `https://${API_HOST}`;

/**
 * Minimum gap between API requests. 1.15 s caps the console at 53 requests in
 * any 60 s window, leaving headroom under Discogs' 60/min (which counts every
 * request from this IP, not just ours).
 */
export const MIN_GAP_MS = 1150;
const MAX_RETRIES = 4;

export interface RateLimitState {
  limit: number | null;
  used: number | null;
  remaining: number | null;
  updatedAt: string | null;
  requestsThisProcess: number;
}

/** Why the client is currently waiting, so a slow sync can say so instead of looking hung. */
export interface ClientHealth {
  lastRetry: { reason: string; at: string; waitSeconds: number } | null;
  lastSuccessAt: string | null;
}

export class DiscogsError extends Error {
  constructor(
    message: string,
    public status: number,
    public url: string,
  ) {
    super(message);
  }
}

export class MissingTokenError extends Error {
  constructor() {
    super('No Discogs token yet. Add one on the setup screen.');
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Serial request queue. Discogs rate-limits by source IP, so every client in a
 * process shares one queue (tests make their own with no gap).
 */
export class RequestQueue {
  private chain: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;
  readonly rateLimit: RateLimitState = { limit: null, used: null, remaining: null, updatedAt: null, requestsThisProcess: 0 };
  readonly health: ClientHealth = { lastRetry: null, lastSuccessAt: null };

  constructor(readonly minGapMs = MIN_GAP_MS) {}

  run<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async waitForSlot() {
    const gap = Date.now() - this.lastRequestAt;
    if (gap < this.minGapMs) await sleep(this.minGapMs - gap);
    // Moving 60 s window: if almost exhausted, let it drain.
    if (this.minGapMs > 0 && this.rateLimit.remaining !== null && this.rateLimit.remaining <= 3) {
      this.noteWait('Discogs rate limit nearly used up', 15);
      await sleep(15_000);
    }
    this.lastRequestAt = Date.now();
  }

  noteWait(reason: string, waitSeconds: number) {
    this.health.lastRetry = { reason, at: new Date().toISOString(), waitSeconds };
  }

  readHeaders(res: Response) {
    const h = (k: string) => {
      const v = res.headers.get(k);
      return v === null ? null : Number(v);
    };
    this.rateLimit.limit = h('x-discogs-ratelimit');
    this.rateLimit.used = h('x-discogs-ratelimit-used');
    this.rateLimit.remaining = h('x-discogs-ratelimit-remaining');
    this.rateLimit.updatedAt = new Date().toISOString();
  }
}

/** The process-wide queue the running app uses. */
export const sharedQueue = new RequestQueue();

/** Where an account's token comes from. Swappable for OAuth tokens in a hosted version. */
export interface TokenStore {
  get(): string | null;
}

export interface Pagination {
  page: number;
  pages: number;
  per_page: number;
  items: number;
}

export interface DiscogsClient {
  get<T>(path: string, params?: Record<string, string | number>): Promise<T>;
  paginate<T>(path: string, key: string, params?: Record<string, string | number>): AsyncGenerator<{ items: T[]; pagination: Pagination }>;
  readonly queue: RequestQueue;
}

/**
 * One client per account. The token is read from the account's store on each
 * request and is only ever sent to api.discogs.com. The client can only GET.
 */
export function createDiscogsClient(tokens: TokenStore, queue: RequestQueue = sharedQueue): DiscogsClient {
  function get<T>(pathOrUrl: string, params: Record<string, string | number> = {}): Promise<T> {
    const token = tokens.get();
    if (!token) return Promise.reject(new MissingTokenError());
    const url = new URL(pathOrUrl.startsWith('http') ? pathOrUrl : API + pathOrUrl);
    if (url.protocol !== 'https:' || url.host !== API_HOST) {
      return Promise.reject(new Error(`Refusing to send the Discogs token to ${url.host}`));
    }
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));

    return queue.run(async () => {
      for (let attempt = 0; ; attempt++) {
        await queue.waitForSlot();
        let res: Response;
        try {
          queue.rateLimit.requestsThisProcess++;
          res = await fetch(url, {
            method: 'GET',
            headers: {
              'User-Agent': config.discogs.userAgent,
              Authorization: `Discogs token=${token}`,
              Accept: 'application/vnd.discogs.v2.discogs+json',
            },
            signal: AbortSignal.timeout(30_000),
          });
        } catch (err) {
          if (attempt >= MAX_RETRIES) throw err;
          const wait = 2 ** attempt * 2;
          queue.noteWait(`Can't reach Discogs (${err instanceof Error ? err.message : err})`, wait);
          await sleep(queue.minGapMs ? wait * 1000 : 0);
          continue;
        }
        queue.readHeaders(res);

        if (res.ok) {
          queue.health.lastSuccessAt = new Date().toISOString();
          return (await res.json()) as T;
        }

        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < MAX_RETRIES) {
          // 429 means the window is spent: wait most of a window.
          const wait = res.status === 429 ? 30 * (attempt + 1) : 2 ** attempt * 2;
          queue.noteWait(res.status === 429 ? 'Discogs rate limit reached' : `Discogs is having trouble (${res.status})`, wait);
          await sleep(queue.minGapMs ? wait * 1000 : 0);
          continue;
        }
        let message = res.statusText;
        try {
          message = ((await res.json()) as { message?: string }).message ?? message;
        } catch {}
        throw new DiscogsError(`Discogs ${res.status} for ${url.pathname}: ${message}`, res.status, url.origin + url.pathname);
      }
    });
  }

  /** Walk every page of a paginated endpoint, yielding each page's items. */
  async function* paginate<T>(path: string, key: string, params: Record<string, string | number> = {}) {
    let page = 1;
    for (;;) {
      const body = await get<Record<string, unknown> & { pagination: Pagination }>(path, { per_page: 100, ...params, page });
      yield { items: (body[key] as T[]) ?? [], pagination: body.pagination };
      if (page >= body.pagination.pages) return;
      page++;
    }
  }

  return { get, paginate, queue };
}

/** Plain fetch for cover images (i.discogs.com CDN, not the rate-limited API). Never carries the token. */
export async function fetchImage(url: string): Promise<Buffer> {
  const u = new URL(url);
  // Only Discogs' image servers: never its web pages (no scraping) and never the API.
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.discogs.com') || ['www.discogs.com', API_HOST].includes(u.hostname)) {
    throw new Error(`Not a Discogs image URL: ${u.hostname}`);
  }
  const res = await fetch(u, {
    headers: { 'User-Agent': config.discogs.userAgent },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Image ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}
