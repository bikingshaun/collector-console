import { cleanArtistName } from '../discogs/sync.js';
import { normArtist, titleVariants } from './normalize.js';

interface ReleaseRow {
  title: string;
  artist: string;
  artists_json: string;
}

/** Every normalised title and artist a release might be listed under, for scorePair. */
export function releaseVariants(r: ReleaseRow) {
  const artists = new Set<string>([normArtist(r.artist)]);
  for (const a of JSON.parse(r.artists_json) as { name: string; anv?: string }[]) {
    artists.add(normArtist(cleanArtistName(a.name)));
    if (a.anv) artists.add(normArtist(a.anv));
    // "山下達郎 = Tatsuro Yamashita" style names
    for (const part of a.name.split(/\s+=\s+/)) artists.add(normArtist(cleanArtistName(part)));
  }
  const arts = [...artists].filter(Boolean);
  const titles = titleVariants(r.title);
  // "The Allman Brothers Band At Fillmore East" -> also try "At Fillmore East"
  for (const t of [...titles]) for (const a of arts) if (t.startsWith(a + ' ')) titles.push(t.slice(a.length + 1));
  return { titles, artists: arts };
}
