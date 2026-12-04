import type { DB } from '../db.js';
import { normArtist, normTitle } from '../match/normalize.js';
import { browse, load, loadAll, type BrowseItem } from './browse.js';

let scanSeq = 0;

/** Read every album in the Roon library into roon_albums. ~1 request per 100 albums. */
export async function scanRoonAlbums(db: DB, log: (m: string) => void = () => {}) {
  const key = `scan-${Date.now()}`;
  const root = await browse({ hierarchy: 'albums', pop_all: true, multi_session_key: key });
  const total = root.list?.count ?? 0;
  const items = await loadAll('albums', key, total);

  const scan = Date.now() + ++scanSeq;
  const now = new Date().toISOString();
  const upsert = db.prepare(
    `INSERT INTO roon_albums (title, artist, image_key, norm_title, norm_artist, first_seen, last_seen_scan, missing)
     VALUES (@title, @artist, @image_key, @norm_title, @norm_artist, @now, @scan, 0)
     ON CONFLICT(title, artist, image_key) DO UPDATE SET last_seen_scan = @scan, missing = 0,
       norm_title = @norm_title, norm_artist = @norm_artist`,
  );
  const count = () => db.prepare(`SELECT COUNT(*) FROM roon_albums`).pluck().get() as number;
  const before = count();
  db.transaction(() => {
    for (const it of items) {
      if (it.hint !== 'list') continue;
      upsert.run({
        title: it.title,
        artist: it.subtitle ?? '',
        image_key: it.image_key ?? '',
        norm_title: normTitle(it.title),
        norm_artist: normArtist(it.subtitle ?? ''),
        now,
        scan,
      });
    }
  })();
  const added = count() - before;
  const missing = db.prepare(`UPDATE roon_albums SET missing = 1 WHERE last_seen_scan <> ? AND missing = 0`).run(scan).changes;
  log(`[roon] library scan: ${items.length} albums (${added} new, ${missing} gone)`);
  return { total: items.length, added, missing };
}

/** Find a Roon album again (item keys don't survive between sessions) and press Play Now on a zone. */
export async function playAlbum(album: { title: string; artist: string; image_key: string }, zone_or_output_id: string) {
  const key = `play-${Date.now()}`;
  const root = await browse({ hierarchy: 'albums', pop_all: true, multi_session_key: key });
  const items = await loadAll('albums', key, root.list?.count ?? 0);
  const same = (it: BrowseItem) => it.title === album.title && (it.subtitle ?? '') === album.artist;
  const hit = items.find((it) => same(it) && (it.image_key ?? '') === album.image_key) ?? items.find(same);
  if (!hit?.item_key) throw new Error(`“${album.title}” is no longer in the Roon library`);

  await browse({ hierarchy: 'albums', item_key: hit.item_key, multi_session_key: key });
  const albumItems = (await load({ hierarchy: 'albums', multi_session_key: key, count: 5 })).items;
  const playAlbumItem = albumItems.find((i) => i.hint === 'action_list' && /^play album$/i.test(i.title)) ?? albumItems[0];
  if (!playAlbumItem?.item_key) throw new Error('Roon offered no Play Album action');

  await browse({ hierarchy: 'albums', item_key: playAlbumItem.item_key, multi_session_key: key });
  const actions = (await load({ hierarchy: 'albums', multi_session_key: key, count: 10 })).items;
  const playNow = actions.find((i) => /^play now$/i.test(i.title)) ?? actions[0];
  if (!playNow?.item_key) throw new Error('Roon offered no Play Now action');

  const res = await browse({ hierarchy: 'albums', item_key: playNow.item_key, multi_session_key: key, zone_or_output_id });
  if (res.is_error) throw new Error(res.message || 'Roon refused to play the album');
}
