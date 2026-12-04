export async function api<T = any>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    method: init?.method ?? (init?.json !== undefined ? 'POST' : 'GET'),
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`);
  return body as T;
}

export function ago(iso?: string | null) {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  const d = Math.round(m / 1440);
  if (d < 60) return `${d} days ago`;
  if (d < 730) return `${Math.round(d / 30)} months ago`;
  return `${Math.round(d / 365)} years ago`;
}

/** "under a minute", "about 12 minutes", "about 2 h 10 min" */
export function duration(seconds: number | null | undefined) {
  if (seconds == null) return '';
  if (seconds < 60) return 'under a minute';
  const m = Math.round(seconds / 60);
  if (m < 90) return `about ${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  const rest = Math.round((m - h * 60) / 5) * 5;
  return `about ${h} h${rest ? ` ${rest} min` : ''}`;
}

export const n = (v: number | null | undefined) => (v == null ? '…' : v.toLocaleString());

export interface SyncProgress {
  startedAt: string;
  firstSync: boolean;
  phase: 'counting' | 'collection' | 'wants' | 'covers' | 'details';
  totals: { collection: number; wants: number } | null;
  estimate: { apiCalls: number; detailCalls: number; covers: number; seconds: number } | null;
  steps: Record<'collection' | 'wants' | 'covers' | 'details', { done: number; total: number | null }>;
  elapsedSeconds: number;
  etaSeconds: number;
  waiting: { reason: string; retryInSeconds: number } | null;
  stalled: { seconds: number; reason: string } | null;
}
