import { roon } from './roon.js';

/** Promise wrappers around RoonApiBrowse. Item keys are only valid within one browse session. */

export interface BrowseItem {
  title: string;
  subtitle?: string | null;
  image_key?: string | null;
  item_key?: string | null;
  hint?: 'action' | 'action_list' | 'list' | 'header' | null;
}

export interface BrowseResult {
  action: 'list' | 'message' | 'none' | 'replace_item' | 'remove_item';
  list?: { title: string; count: number; level: number; subtitle?: string; hint?: string };
  message?: string;
  is_error?: boolean;
}

export interface BrowseOpts {
  hierarchy: string;
  multi_session_key?: string;
  item_key?: string;
  input?: string;
  zone_or_output_id?: string;
  pop_all?: boolean;
  pop_levels?: number;
  refresh_list?: boolean;
}

function svc() {
  if (!roon.browse) throw new Error('Roon is not connected');
  return roon.browse;
}

export function browse(opts: BrowseOpts): Promise<BrowseResult> {
  const b = svc();
  return new Promise((resolve, reject) =>
    b.browse(opts, (err: string | false, body: BrowseResult) => (err ? reject(new Error(`Roon browse: ${err}`)) : resolve(body))),
  );
}

export function load(opts: { hierarchy: string; multi_session_key?: string; offset?: number; count?: number; level?: number }) {
  const b = svc();
  return new Promise<{ items: BrowseItem[]; offset: number; list: BrowseResult['list'] }>((resolve, reject) =>
    b.load(opts, (err: string | false, body: any) => (err ? reject(new Error(`Roon load: ${err}`)) : resolve(body))),
  );
}

/** Load every item of the current list in pages. */
export async function loadAll(hierarchy: string, multi_session_key: string | undefined, total: number) {
  const items: BrowseItem[] = [];
  for (let offset = 0; offset < total; offset += 100) {
    const page = await load({ hierarchy, multi_session_key, offset, count: 100 });
    items.push(...page.items);
  }
  return items;
}
