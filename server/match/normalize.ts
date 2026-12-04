/**
 * Name normalisation and fuzzy scoring for linking Discogs releases to Roon albums.
 * Pure functions, no I/O.
 */

const EDITION_WORDS =
  /\b(remaster(ed)?|deluxe|edition|expanded|anniversary|bonus|reissue|re-issue|mono|stereo|version|mix|special|collector'?s|legacy|super|hi-?res|24[- ]?bit|\d{2,3}\s?k(hz)?|vinyl|lp|ost|original (motion picture )?soundtrack|explicit|clean)\b/i;

/** Strip "(2011 Remaster)", "[Deluxe Edition]", "(1982)", " - 2009 Remastered Version" and similar. */
export function stripEdition(title: string): string {
  let t = title;
  // Bracketed groups that look like edition info or a bare year
  t = t.replace(/\s*[([]([^)\]]*)[)\]]/g, (m, inner: string) =>
    EDITION_WORDS.test(inner) || /^\s*\d{4}\s*$/.test(inner) ? '' : m,
  );
  // Trailing " - 2009 Remaster" / " – Deluxe Edition"
  t = t.replace(/\s+[-–—:]\s+[^-–—:]*$/, (m) => (EDITION_WORDS.test(m) || /\b\d{4}\b/.test(m) ? '' : m));
  return t.trim() || title.trim();
}

export function normalize(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '') // accents (applied the same way to both sides)
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/^the\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const ROMAN: Record<string, string> = {
  ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9', xi: '11', xii: '12', xiii: '13',
};
/** Titles only: "Alfredo II" and "Alfredo 2" are the same album. Single I/V/X stay words. */
export function normTitle(title: string): string {
  return normalize(stripEdition(title))
    .split(' ')
    .map((w) => ROMAN[w] ?? w)
    .join(' ');
}

const VARIOUS = new Set(['various', 'various artists', 'va']);
export function normArtist(artist: string): string {
  const n = normalize(artist.replace(/\s\(\d+\)$/, ''));
  return VARIOUS.has(n) ? 'various artists' : n;
}

/** Discogs joins translated titles with " = " (e.g. "Ride On Time = ライド・オン・タイム"). */
export function titleVariants(title: string): string[] {
  const parts = title.split(/\s+=\s+/).map((p) => p.trim()).filter(Boolean);
  return [...new Set([title, ...parts].map(normTitle).filter(Boolean))];
}

/** Split a credit like "Zara Larsson / PinkPantheress" or "A & B" into individual artists. */
export function splitArtists(s: string): string[] {
  return s
    .split(/\s*(?:\/|,|;|\bfeat\.?|\bfeaturing\b|\bwith\b|\s&\s|\sand\s|\sx\s|\s=\s)\s*/i)
    .map((a) => normArtist(a))
    .filter(Boolean);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

export function ratio(a: string, b: string): number {
  if (!a && !b) return 1;
  return 1 - levenshtein(a, b) / Math.max(a.length, b.length);
}

const NUMBERISH = /^\d+$/;
/** Digits and Roman numerals in a title: "led zeppelin ii" -> ["ii"]. Volumes, sequels and years must agree. */
function numberTokens(s: string): string {
  return s.split(' ').filter((t) => NUMBERISH.test(t)).sort().join(' ');
}

const sortTokens = (s: string) => s.split(' ').sort().join(' ');

/**
 * Whole-string similarity, tolerant of word order but not of extra words:
 * "Gimme Fiction" vs "Gimme Fiction Home Demos" stays low on purpose.
 */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const base = Math.max(ratio(a, b), ratio(sortTokens(a), sortTokens(b)));
  return numberTokens(a) === numberTokens(b) ? base : Math.min(base, 0.5);
}

export interface Candidate {
  title: string; // normalised
  artist: string; // normalised
  rawArtist?: string; // as Roon shows it, for splitting "A / B" credits
}

/**
 * Score a Discogs release (all its title and artist variants) against a Roon album.
 * Artist weighs 40%, title 60%. A near-identical title with an artist in another
 * script (e.g. 山下達郎 vs Tatsuro Yamashita) lands in the review band, not auto.
 */
export function scorePair(release: { titles: string[]; artists: string[] }, album: Candidate): number {
  let titleSim = 0;
  for (const t of release.titles) titleSim = Math.max(titleSim, similarity(t, album.title));
  if (titleSim < 0.6) return titleSim * 0.6;
  let artistSim = 0;
  const albumArtists = [album.artist, ...splitArtists(album.rawArtist ?? album.artist)];
  for (const a of release.artists) for (const b of albumArtists) artistSim = Math.max(artistSim, similarity(a, b));
  const score = 0.4 * artistSim + 0.6 * titleSim;
  // Same title, artist written another way (e.g. 山下達郎 vs Tatsuro Yamashita): ask, don't link.
  if (artistSim < 0.5 && titleSim >= 0.97 && release.titles.some((t) => t.split(' ').length >= 2)) return Math.max(score, 0.76);
  return score;
}

/** Hints that a Roon album is a high-resolution copy, used to order Play in Roon. */
export function hiResHint(title: string): number {
  return /\b(24[- ]?bit|hi-?res|high resolution|(88|96|176|192)\s?k(hz)?|dsd|mqa|sacd)\b/i.test(title) ? 1 : 0;
}
