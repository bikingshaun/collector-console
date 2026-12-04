import { config, requireDiscogsToken } from '../config.js';

const API = 'https://api.discogs.com';

/**
 * Minimum gap between API requests. 1.15 s caps the console at 53 requests in
 * any 60 s window, leaving headroom under Discogs' 60/min (which counts every
 * request from this IP, not just ours).
 */
const MIN_GAP_MS = 1150;
const MAX_RETRIES = 4;

export interface RateLimitState {
  limit: number | null;
  used: number | null;
  remaining: number | null;
  updatedAt: string | null;
  requestsThisProcess: number;
}

export const rateLimit: RateLimitState = {
  limit: null,
  used: null,
  remaining: null,
  updatedAt: null,
  requestsThisProcess: 0,
};

export class DiscogsError extends Error {
  constructor(
    message: string,
    public status: number,
    public url: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Serial queue: every Discogs API call goes through here, one at a time,
 * spaced by MIN_GAP_MS and slowed further when the rate-limit headers say
 * the 60-second window is nearly spent.
 */
let chain: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function waitForSlot() {
  const gap = Date.now() - lastRequestAt;
  if (gap < MIN_GAP_MS) await sleep(MIN_GAP_MS - gap);
  // Moving 60s window: if almost exhausted, let it drain.
  if (rateLimit.remaining !== null && rateLimit.remaining <= 3) {
    await sleep(15_000);
  }
  lastRequestAt = Date.now();
}

function readRateHeaders(res: Response) {
  const h = (k: string) => {
    const v = res.headers.get(k);
    return v === null ? null : Number(v);
  };
  rateLimit.limit = h('x-discogs-ratelimit');
  rateLimit.used = h('x-discogs-ratelimit-used');
  rateLimit.remaining = h('x-discogs-ratelimit-remaining');
  rateLimit.updatedAt = new Date().toISOString();
}

export function discogsGet<T>(pathOrUrl: string, params: Record<string, string | number> = {}): Promise<T> {
  const token = requireDiscogsToken();
  const url = new URL(pathOrUrl.startsWith('http') ? pathOrUrl : API + pathOrUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));

  return enqueue(async () => {
    for (let attempt = 0; ; attempt++) {
      await waitForSlot();
      let res: Response;
      try {
        rateLimit.requestsThisProcess++;
        res = await fetch(url, {
          headers: {
            'User-Agent': config.discogs.userAgent,
            Authorization: `Discogs token=${token}`,
            Accept: 'application/vnd.discogs.v2.discogs+json',
          },
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        if (attempt >= MAX_RETRIES) throw err;
        await sleep(2_000 * 2 ** attempt);
        continue;
      }
      readRateHeaders(res);

      if (res.ok) return (await res.json()) as T;

      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < MAX_RETRIES) {
        // 429 means the window is spent: wait most of a window.
        await sleep(res.status === 429 ? 30_000 * (attempt + 1) : 2_000 * 2 ** attempt);
        continue;
      }
      let message = res.statusText;
      try {
        message = ((await res.json()) as { message?: string }).message ?? message;
      } catch {}
      throw new DiscogsError(`Discogs ${res.status} for ${url.pathname}: ${message}`, res.status, url.toString());
    }
  });
}

export interface Pagination {
  page: number;
  pages: number;
  per_page: number;
  items: number;
}

/** Walk every page of a paginated endpoint, yielding each page's items. */
export async function* paginate<T>(
  path: string,
  key: string,
  params: Record<string, string | number> = {},
): AsyncGenerator<{ items: T[]; pagination: Pagination }> {
  let page = 1;
  for (;;) {
    const body = await discogsGet<Record<string, unknown> & { pagination: Pagination }>(path, {
      per_page: 100,
      ...params,
      page,
    });
    yield { items: (body[key] as T[]) ?? [], pagination: body.pagination };
    if (page >= body.pagination.pages) return;
    page++;
  }
}

/** Plain fetch for cover images (i.discogs.com CDN, not the rate-limited API). */
export async function fetchImage(url: string): Promise<Buffer> {
  const res = await fetch(url, {
    headers: { 'User-Agent': config.discogs.userAgent },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Image ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}
