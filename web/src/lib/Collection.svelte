<script lang="ts">
  import { api, ago } from './api';
  import { live } from './live.svelte';
  import DigitalCopies from './DigitalCopies.svelte';

  type Release = {
    release_id: number;
    instance_id: number;
    title: string;
    artist: string;
    year: number | null;
    label: string | null;
    catno: string | null;
    format_notes: string | null;
    country: string | null;
    genres: string[];
    styles: string[];
    cover: string | null;
    date_added: string;
    rating: number;
    digital: number;
    last_spun: string | null;
  };

  let records = $state<Release[]>([]);
  let selected = $state<Release | null>(null);
  let drawer = $state(false);
  let error = $state('');

  // Filters
  let query = $state('');
  let genres = $state<string[]>([]);
  let styles = $state<string[]>([]);
  let labels = $state<string[]>([]);
  let decades = $state<number[]>([]);
  let added = $state<'any' | '30' | '180' | '365'>('any');
  let digitalOnly = $state(false);
  let sort = $state<'added' | 'artist' | 'year' | 'title'>('added');
  let labelQuery = $state('');

  async function load() {
    try {
      records = await api<Release[]>('/api/collection');
      error = '';
    } catch (e) {
      error = String(e);
    }
  }
  $effect(() => {
    live.libraryVersion;
    load();
  });

  const count = <K,>(items: K[]) => {
    const m = new Map<K, number>();
    for (const k of items) m.set(k, (m.get(k) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const facetGenres = $derived(count(records.flatMap((r) => r.genres)));
  const facetStyles = $derived(count(records.flatMap((r) => r.styles)));
  const facetLabels = $derived(count(records.map((r) => r.label).filter((l): l is string => !!l)));
  const facetDecades = $derived(
    count(records.map((r) => (r.year ? Math.floor(r.year / 10) * 10 : null)).filter((d): d is number => d !== null)).sort(
      (a, b) => a[0] - b[0],
    ),
  );
  const shownLabels = $derived(
    labelQuery.trim()
      ? facetLabels.filter(([l]) => l.toLowerCase().includes(labelQuery.trim().toLowerCase()))
      : facetLabels.slice(0, 16),
  );

  const activeCount = $derived(
    genres.length + styles.length + labels.length + decades.length + (added !== 'any' ? 1 : 0) + (digitalOnly ? 1 : 0),
  );

  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const since = added === 'any' ? 0 : Date.now() - Number(added) * 86_400_000;
    const out = records.filter((r) => {
      if (q && ![r.artist, r.title, r.label, r.catno, r.year, ...r.genres, ...r.styles].filter(Boolean).join(' ').toLowerCase().includes(q))
        return false;
      if (genres.length && !r.genres.some((g) => genres.includes(g))) return false;
      if (styles.length && !r.styles.some((s) => styles.includes(s))) return false;
      if (labels.length && !(r.label && labels.includes(r.label))) return false;
      if (decades.length && !(r.year && decades.includes(Math.floor(r.year / 10) * 10))) return false;
      if (since && Date.parse(r.date_added) < since) return false;
      if (digitalOnly && !r.digital) return false;
      return true;
    });
    const by = {
      added: (a: Release, b: Release) => b.date_added.localeCompare(a.date_added),
      artist: (a: Release, b: Release) => a.artist.localeCompare(b.artist) || (a.year ?? 0) - (b.year ?? 0),
      year: (a: Release, b: Release) => (a.year ?? 9999) - (b.year ?? 9999),
      title: (a: Release, b: Release) => a.title.localeCompare(b.title),
    }[sort];
    return out.sort(by);
  });

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  function clearAll() {
    genres = [];
    styles = [];
    labels = [];
    decades = [];
    added = 'any';
    digitalOnly = false;
  }
  const ADDED = [
    { v: 'any', l: 'Any time' },
    { v: '30', l: 'Last 30 days' },
    { v: '180', l: 'Last 6 months' },
    { v: '365', l: 'Last year' },
  ] as const;
  const SORTS = [
    { v: 'added', l: 'Date added' },
    { v: 'artist', l: 'Artist' },
    { v: 'year', l: 'Year' },
    { v: 'title', l: 'Title' },
  ] as const;
</script>

<div class="tools">
  <input type="search" placeholder="Search artist, title, label, cat no…" bind:value={query} />
  <button class="ctl" class:active={activeCount > 0} onclick={() => (drawer = true)}>
    Filters{#if activeCount}<b>{activeCount}</b>{/if}
  </button>
  <label class="sort">
    <span class="plate-label">Sort</span>
    <select bind:value={sort}>
      {#each SORTS as s}<option value={s.v}>{s.l}</option>{/each}
    </select>
  </label>
  <span class="readout count">{String(filtered.length).padStart(3, '0')}</span>
</div>

{#if activeCount}
  <div class="active">
    {#each decades as d}<button onclick={() => (decades = toggle(decades, d))}>{d}s ✕</button>{/each}
    {#each genres as g}<button onclick={() => (genres = toggle(genres, g))}>{g} ✕</button>{/each}
    {#each styles as s}<button onclick={() => (styles = toggle(styles, s))}>{s} ✕</button>{/each}
    {#each labels as l}<button onclick={() => (labels = toggle(labels, l))}>{l} ✕</button>{/each}
    {#if added !== 'any'}<button onclick={() => (added = 'any')}>{ADDED.find((a) => a.v === added)?.l} ✕</button>{/if}
    {#if digitalOnly}<button onclick={() => (digitalOnly = false)}>In Roon ✕</button>{/if}
    <button class="clear" onclick={clearAll}>Clear all</button>
  </div>
{/if}

{#if error}<p class="warn pad">{error}</p>{/if}

<main class="grid">
  {#each filtered as r (r.instance_id)}
    <button class="card" onclick={() => (selected = r)}>
      <div class="sleeve">
        {#if r.cover}<img src={r.cover} alt="" loading="lazy" />{:else}<div class="nocover">{r.artist}</div>{/if}
        {#if r.digital}<span class="dig" title="Digital copy in Roon">♪</span>{/if}
      </div>
      <div class="meta">
        <div class="title">{r.title}</div>
        <div class="artist">{r.artist}</div>
      </div>
    </button>
  {:else}
    <p class="muted">No records match.</p>
  {/each}
</main>

{#if drawer}
  <div class="scrim" role="presentation" onclick={() => (drawer = false)}></div>
  <aside class="drawer left" aria-label="Filters">
    <div class="dhead">
      <span class="plate-label">Filters</span>
      <button class="link" onclick={clearAll} disabled={!activeCount}>Clear</button>
      <button class="close" onclick={() => (drawer = false)} aria-label="Close">✕</button>
    </div>

    <section>
      <h4>Date added</h4>
      <div class="chips">
        {#each ADDED as a}<button class:on={added === a.v} onclick={() => (added = a.v)}>{a.l}</button>{/each}
      </div>
    </section>
    <section>
      <h4>Digital copy</h4>
      <div class="chips"><button class:on={digitalOnly} onclick={() => (digitalOnly = !digitalOnly)}>♪ In Roon</button></div>
    </section>
    <section>
      <h4>Decade</h4>
      <div class="chips">
        {#each facetDecades as [d, n]}<button class:on={decades.includes(d)} onclick={() => (decades = toggle(decades, d))}>{d}s <i>{n}</i></button>{/each}
      </div>
    </section>
    <section>
      <h4>Genre</h4>
      <div class="chips">
        {#each facetGenres as [g, n]}<button class:on={genres.includes(g)} onclick={() => (genres = toggle(genres, g))}>{g} <i>{n}</i></button>{/each}
      </div>
    </section>
    <section>
      <h4>Style</h4>
      <div class="chips">
        {#each facetStyles as [s, n]}<button class:on={styles.includes(s)} onclick={() => (styles = toggle(styles, s))}>{s} <i>{n}</i></button>{/each}
      </div>
    </section>
    <section>
      <h4>Label</h4>
      <input class="find" type="search" placeholder="Find a label…" bind:value={labelQuery} />
      <div class="chips">
        {#each shownLabels as [l, n]}<button class:on={labels.includes(l)} onclick={() => (labels = toggle(labels, l))}>{l} <i>{n}</i></button>{/each}
      </div>
    </section>
    <button class="done" onclick={() => (drawer = false)}>Show {filtered.length} records</button>
  </aside>
{/if}

{#if selected}
  <div class="scrim" role="presentation" onclick={() => (selected = null)}></div>
  <aside class="drawer right" aria-label="Record details">
    <button class="close floating" onclick={() => (selected = null)} aria-label="Close">✕</button>
    {#if selected.cover}<img class="big" src={selected.cover} alt="" />{/if}
    <h2>{selected.title}</h2>
    <p class="sartist">{selected.artist}</p>
    <dl>
      <dt>Label</dt><dd>{selected.label ?? '–'}</dd>
      <dt>Cat no</dt><dd class="mono">{selected.catno ?? '–'}</dd>
      <dt>Country</dt><dd>{selected.country ?? '…'}</dd>
      <dt>Year</dt><dd>{selected.year ?? '–'}</dd>
      <dt>Format</dt><dd>{selected.format_notes ?? '–'}</dd>
      <dt>Genre</dt><dd>{[...selected.genres, ...selected.styles].join(', ') || '–'}</dd>
      <dt>Added</dt><dd>{new Date(selected.date_added).toLocaleDateString()}</dd>
      <dt>Last spun</dt><dd>{selected.last_spun ? ago(selected.last_spun) : 'not logged yet'}</dd>
    </dl>
    <DigitalCopies release_id={selected.release_id} />
    <a class="ext" href={`https://www.discogs.com/release/${selected.release_id}`} target="_blank" rel="noreferrer">Open on Discogs ↗</a>
  </aside>
{/if}

<style>
  .tools { display: flex; align-items: center; gap: 12px; padding: 16px 20px 8px; }
  .tools input {
    flex: 1; max-width: 480px; min-height: 44px; padding: 0 16px; border-radius: 22px;
    border: 1px solid var(--line); background: var(--panel); color: var(--text);
  }
  .ctl {
    min-height: 44px; padding: 0 18px; border-radius: 22px; border: 1px solid var(--line); background: var(--panel-2);
    display: flex; align-items: center; gap: 8px;
  }
  .ctl.active { border-color: var(--amber); color: var(--amber); }
  .ctl b { background: var(--amber); color: var(--bg); border-radius: 10px; padding: 0 7px; font-size: 12px; }
  .sort { display: flex; align-items: center; gap: 8px; }
  .sort select {
    min-height: 44px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel-2);
    color: var(--text); font: inherit;
  }
  .count { margin-left: auto; font-size: 20px; letter-spacing: 0.08em; }
  .active { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 20px 8px; }
  .active button {
    min-height: 36px; padding: 0 12px; border-radius: 18px; border: 1px solid var(--amber); background: transparent;
    color: var(--amber); font-size: 12px;
  }
  .active .clear { border-color: var(--line); color: var(--muted); }
  .grid { display: grid; gap: 22px 18px; padding: 10px 20px 48px; grid-template-columns: repeat(auto-fill, minmax(156px, 1fr)); }
  .card { padding: 0; border: 0; background: none; text-align: left; }
  .sleeve { position: relative; }
  .sleeve img, .nocover {
    width: 100%; aspect-ratio: 1; object-fit: cover; display: block; border-radius: 2px; background: var(--panel);
    box-shadow: 0 1px 0 rgb(255 255 255 / 0.06) inset, 0 8px 20px rgb(0 0 0 / 0.55);
    transition: transform 0.15s ease;
  }
  .card:active .sleeve img { transform: scale(0.97); }
  .nocover { display: grid; place-items: center; padding: 12px; color: var(--muted); text-align: center; font-size: 13px; }
  .dig {
    position: absolute; bottom: 6px; right: 6px; width: 24px; height: 24px; border-radius: 12px; display: grid; place-items: center;
    background: rgb(0 0 0 / 0.72); color: var(--amber); font-size: 13px; box-shadow: 0 0 0 1px rgb(242 169 59 / 0.35);
  }
  .meta { padding: 8px 2px 0; }
  .title { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .artist { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .muted { color: var(--muted); }
  .warn { color: var(--red); }
  .pad { padding: 0 20px; }

  .scrim { position: fixed; inset: 0; background: rgb(0 0 0 / 0.6); z-index: 20; backdrop-filter: blur(2px); }
  .drawer {
    position: fixed; top: 0; bottom: 0; z-index: 21; overflow-y: auto; width: min(440px, 100%);
    background: var(--panel); padding: 20px 22px calc(28px + env(safe-area-inset-bottom));
    box-shadow: 0 0 40px rgb(0 0 0 / 0.6);
  }
  .drawer.left { left: 0; border-right: 1px solid var(--line); animation: inL 0.2s ease-out; }
  .drawer.right { right: 0; border-left: 1px solid var(--line); animation: inR 0.2s ease-out; }
  @keyframes inL { from { transform: translateX(-24px); opacity: 0; } }
  @keyframes inR { from { transform: translateX(24px); opacity: 0; } }
  .dhead { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
  .dhead .plate-label { flex: 1; font-size: 12px; }
  .link { background: none; border: 0; color: var(--amber); min-height: 44px; padding: 0 8px; }
  .link:disabled { color: var(--muted); opacity: 0.5; }
  section { margin-top: 18px; }
  h4 { margin: 0 0 8px; font-size: 12px; color: var(--muted); font-weight: 600; letter-spacing: 0.06em; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .chips button {
    min-height: 44px; padding: 0 14px; border-radius: 22px; border: 1px solid var(--line); background: transparent; font-size: 13px;
  }
  .chips button.on { background: var(--amber); border-color: var(--amber); color: var(--bg); font-weight: 600; }
  .chips i { font-style: normal; opacity: 0.55; font-size: 11px; margin-left: 4px; }
  .find {
    width: 100%; min-height: 44px; padding: 0 14px; border-radius: 22px; border: 1px solid var(--line); background: var(--bg);
    color: var(--text); margin-bottom: 8px;
  }
  .done {
    position: sticky; bottom: 0; width: 100%; margin-top: 24px; min-height: 52px; border-radius: 26px; border: 0;
    background: var(--amber); color: var(--bg); font-weight: 650; font-size: 15px; box-shadow: 0 -10px 20px var(--panel);
  }
  .close { width: 44px; height: 44px; border-radius: 22px; border: 0; background: rgb(0 0 0 / 0.5); }
  .close.floating { position: absolute; top: 14px; right: 14px; }
  .big { width: 100%; border-radius: 2px; box-shadow: 0 14px 34px rgb(0 0 0 / 0.6); }
  h2 { margin: 18px 0 4px; font-size: 24px; font-family: var(--font-display); line-height: 1.2; }
  .sartist { margin: 0; color: var(--muted); font-size: 16px; }
  dl { display: grid; grid-template-columns: 92px 1fr; gap: 8px 12px; font-size: 14px; margin-top: 20px; }
  dt { color: var(--muted); }
  dd { margin: 0; }
  .mono { font-family: var(--font-readout); font-size: 13px; }
  .ext { color: var(--amber); display: inline-flex; align-items: center; margin-top: 16px; min-height: 44px; }
  @media (max-width: 640px) {
    .sort .plate-label { display: none; }
    .count { display: none; }
  }
</style>
