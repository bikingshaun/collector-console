<script lang="ts">
  import { api } from './api';
  import Empty from './Empty.svelte';
  import { live } from './live.svelte';

  type Facet = { value: string | number; n: number };
  type Mood = { id: number; name: string; filters: { genres?: string[]; styles?: string[]; decades?: number[] } };
  type Pick = {
    release_id: number;
    title: string;
    artist: string;
    year: number | null;
    label: string | null;
    catno: string | null;
    country: string | null;
    format_notes: string | null;
    released: string | null;
    genres: string[];
    styles: string[];
    cover: string | null;
    reason: string;
  };

  let facets = $state<{ genres: Facet[]; styles: Facet[]; decades: Facet[] }>({ genres: [], styles: [], decades: [] });
  let loaded = $state(false);
  // Facets list every genre present, so none means the collection is empty.
  const emptyCollection = $derived(loaded && !facets.genres.length && !facets.decades.length);
  let moods = $state<Mood[]>([]);
  let mood = $state<number | null>(null);
  let genres = $state<string[]>([]);
  let styles = $state<string[]>([]);
  let decades = $state<number[]>([]);
  let showAllStyles = $state(false);
  let editMoods = $state(false);

  let current = $state<Pick | null>(null);
  let poolSize = $state(0);
  let seen: number[] = [];
  let busy = $state(false);
  let message = $state('');
  let logged = $state<{ play_id: number; title: string } | null>(null);
  let revealKey = $state(0);
  let revealEl = $state<HTMLDivElement>();

  const anyFilter = $derived(mood !== null || genres.length + styles.length + decades.length > 0);

  // Reload the filter chips when the collection changes (e.g. the first sync finishing).
  $effect(() => {
    live.libraryVersion;
    Promise.all([api('/api/facets'), api('/api/moods')]).then(([f, m]) => {
      facets = f;
      moods = m;
      loaded = true;
    });
  });

  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  function chooseMood(id: number) {
    mood = mood === id ? null : id;
    seen = [];
  }
  function clearFilters() {
    mood = null;
    genres = [];
    styles = [];
    decades = [];
    seen = [];
  }

  async function spin(again = false) {
    busy = true;
    message = '';
    logged = null;
    if (!again) seen = [];
    const q = new URLSearchParams();
    if (genres.length) q.set('genres', genres.join(','));
    if (styles.length) q.set('styles', styles.join(','));
    if (decades.length) q.set('decades', decades.join(','));
    if (mood !== null) q.set('mood', String(mood));
    if (seen.length) q.set('exclude', seen.join(','));
    try {
      const r = await api<{ pick: Pick | null; poolSize: number }>(`/api/spin?${q}`);
      current = r.pick;
      poolSize = r.poolSize;
      if (r.pick) {
        seen = [...seen, r.pick.release_id];
        revealKey++;
        // The filter rows can push the reveal below the fold on the iPad.
        requestAnimationFrame(() => revealEl?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      } else {
        message = 'Nothing fits those filters (or everything that does was spun in the last two weeks).';
      }
    } catch (e) {
      message = String(e);
    } finally {
      busy = false;
    }
  }

  async function spinning() {
    if (!current) return;
    const r = await api<{ play_id: number }>('/api/plays', { json: { release_id: current.release_id } });
    logged = { play_id: r.play_id, title: current.title };
  }
  async function undo() {
    if (!logged) return;
    await api(`/api/plays/${logged.play_id}`, { method: 'DELETE' });
    logged = null;
  }

  async function saveMood() {
    const name = prompt('Name this mood', '');
    if (!name) return;
    await api('/api/moods', { json: { name, filters: { genres, styles, decades } } });
    moods = await api('/api/moods');
    const m = moods.find((x) => x.name === name);
    if (m) {
      genres = [];
      styles = [];
      decades = [];
      mood = m.id;
    }
  }
  async function deleteMood(m: Mood) {
    if (!confirm(`Delete the mood “${m.name}”?`)) return;
    await api(`/api/moods/${m.id}`, { method: 'DELETE' });
    moods = await api('/api/moods');
    if (mood === m.id) mood = null;
  }

  const topStyles = $derived(showAllStyles ? facets.styles : facets.styles.slice(0, 14));
</script>

<section class="spin">
  {#if emptyCollection}
    <Empty title="Nothing to spin yet">
      <p>Spin Next picks from your Discogs collection, which is empty here so far. If your first sync is still running,
        your records will appear within a minute or two.</p>
      <p>Otherwise, add records to your <a href="https://www.discogs.com/my" target="_blank" rel="noreferrer">Discogs collection</a> and press Sync.</p>
    </Empty>
  {:else}
  <div class="filters">
    <div class="row">
      <span class="lbl">Mood</span>
      {#each moods as m (m.id)}
        {#if editMoods}
          <button class="chip mood del" onclick={() => deleteMood(m)} aria-label={`Delete ${m.name}`}>{m.name} ✕</button>
        {:else}
          <button class="chip mood" class:on={mood === m.id} onclick={() => chooseMood(m.id)}>{m.name}</button>
        {/if}
      {/each}
      {#if moods.length}
        <button class="chip ghost" onclick={() => (editMoods = !editMoods)}>{editMoods ? 'Done' : 'Edit'}</button>
      {/if}
      {#if genres.length + styles.length + decades.length}
        <button class="chip ghost" onclick={saveMood}>＋ Save as mood</button>
      {/if}
    </div>
    <div class="row">
      <span class="lbl">Decade</span>
      {#each facets.decades as d (d.value)}
        <button class="chip" class:on={decades.includes(Number(d.value))} onclick={() => { decades = toggle(decades, Number(d.value)); seen = []; }}>
          {String(d.value).slice(2)}s
        </button>
      {/each}
    </div>
    <div class="row">
      <span class="lbl">Genre</span>
      {#each facets.genres as g (g.value)}
        <button class="chip" class:on={genres.includes(String(g.value))} onclick={() => { genres = toggle(genres, String(g.value)); seen = []; }}>{g.value}</button>
      {/each}
    </div>
    <div class="row">
      <span class="lbl">Style</span>
      {#each topStyles as s (s.value)}
        <button class="chip" class:on={styles.includes(String(s.value))} onclick={() => { styles = toggle(styles, String(s.value)); seen = []; }}>{s.value}</button>
      {/each}
      {#if facets.styles.length > 14}
        <button class="chip ghost" onclick={() => (showAllStyles = !showAllStyles)}>{showAllStyles ? 'Fewer' : `+${facets.styles.length - 14} more`}</button>
      {/if}
    </div>
    {#if anyFilter}<button class="clear" onclick={clearFilters}>Clear filters</button>{/if}
  </div>

  {#if !current}
    <div class="hero">
      <button class="big" onclick={() => spin()} disabled={busy}>
        <span class="disc" class:turning={busy}></span>
        <span>What should I spin next?</span>
      </button>
      {#if message}<p class="msg">{message}</p>{/if}
    </div>
  {:else}
    {#key revealKey}
      <div class="reveal" bind:this={revealEl}>
        <div class="cover">
          {#if current.cover}<img src={current.cover} alt="" />{:else}<div class="nocover"></div>{/if}
        </div>
        <div class="info">
          <div class="reason">{current.reason}</div>
          <h2>{current.title}</h2>
          <div class="artist">{current.artist}</div>
          <dl>
            <dt>Label</dt><dd>{current.label ?? '–'} {current.catno ? `· ${current.catno}` : ''}</dd>
            <dt>Pressing</dt><dd>{[current.country, current.released ?? current.year].filter(Boolean).join(' · ') || '–'}</dd>
            <dt>Format</dt><dd>{current.format_notes ?? '–'}</dd>
            <dt>Style</dt><dd>{[...current.genres, ...current.styles].join(', ')}</dd>
          </dl>

          <div class="actions">
            {#if logged}
              <div class="logged">Logged as spinning now · <button class="link" onclick={undo}>Undo</button></div>
            {:else}
              <button class="primary" onclick={spinning}>Spinning it</button>
            {/if}
            <button onclick={() => spin(true)} disabled={busy}>Shuffle again</button>
            <a class="ext" href={`https://www.discogs.com/release/${current.release_id}`} target="_blank" rel="noreferrer">Open on Discogs ↗</a>
          </div>
          {#if message}<p class="msg">{message}</p>{/if}
          <div class="pool">Picked from {poolSize} eligible records</div>
        </div>
      </div>
    {/key}
  {/if}
  {/if}
</section>

<style>
  .spin { padding: 8px 20px 40px; }
  .filters { display: flex; flex-direction: column; gap: 8px; margin-bottom: 20px; }
  .row { display: flex; align-items: center; gap: 6px; overflow-x: auto; scrollbar-width: none; padding-bottom: 2px; }
  .lbl { flex: none; width: 62px; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); }
  .chip {
    flex: none; min-height: 44px; padding: 0 14px; border-radius: 22px; border: 1px solid var(--line); background: transparent;
    font-size: 13px; white-space: nowrap;
  }
  .chip.on { background: var(--amber); border-color: var(--amber); color: var(--bg); font-weight: 600; }
  .chip.mood { border-color: #4a3b1c; }
  .chip.ghost { border-style: dashed; color: var(--muted); }
  .chip.del { border-color: var(--red); color: var(--red); }
  .clear { align-self: flex-start; background: none; border: 0; color: var(--muted); text-decoration: underline; min-height: 44px; }
  .hero { display: grid; place-items: center; padding: 40px 0; gap: 16px; }
  .big {
    display: flex; flex-direction: column; align-items: center; gap: 20px; padding: 40px 64px; border-radius: 28px; border: 0;
    background: radial-gradient(circle at 50% 30%, #2a2112, #13110c);
    box-shadow: inset 0 1px 0 var(--metal-hi), 0 0 0 1px #000, 0 18px 40px rgb(0 0 0 / 0.6);
    font-size: 22px; font-weight: 650; font-family: var(--font-display);
  }
  .big:active { transform: scale(0.99); }
  .disc {
    width: 140px; height: 140px; border-radius: 50%;
    background: repeating-radial-gradient(circle, #111 0 2px, #1b1b1b 2px 4px);
    box-shadow: inset 0 0 0 44px #111, inset 0 0 0 46px var(--amber), 0 10px 30px rgb(0 0 0 / 0.6);
  }
  .turning { animation: spin 1.2s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .reveal { scroll-margin-top: 70px; display: grid; grid-template-columns: minmax(0, 460px) 1fr; gap: 32px; align-items: start; animation: rise 0.45s ease-out; }
  @keyframes rise { from { opacity: 0; transform: translateY(12px) scale(0.98); } }
  .cover img, .nocover { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 4px; box-shadow: 0 20px 50px rgb(0 0 0 / 0.7); display: block; background: var(--panel); }
  .reason { color: var(--amber); font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; text-shadow: 0 0 8px var(--amber-glow); }
  h2 { font-size: 34px; margin: 8px 0 4px; line-height: 1.12; font-family: var(--font-display); letter-spacing: -0.015em; }
  .artist { font-size: 18px; color: var(--muted); }
  dl { display: grid; grid-template-columns: 80px 1fr; gap: 8px 12px; margin: 22px 0; font-size: 14px; }
  dt { color: var(--muted); }
  dd { margin: 0; }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .actions button {
    min-height: 52px; padding: 0 22px; border-radius: 26px; border: 1px solid var(--line); background: #1d1a14; font-size: 15px;
  }
  .actions .primary { background: var(--amber); border-color: var(--amber); color: var(--bg); font-weight: 650; }
  .actions button:disabled { opacity: 0.4; }
  .ext { color: var(--amber); display: inline-flex; align-items: center; min-height: 44px; padding: 0 6px; font-size: 14px; }
  .logged { color: var(--green); min-height: 52px; display: flex; align-items: center; gap: 6px; }
  .link { background: none !important; border: 0 !important; color: var(--text); text-decoration: underline; padding: 0 !important; min-height: 44px !important; }
  .pool { color: var(--muted); font-size: 12px; margin-top: 12px; }
  .msg { color: var(--muted); }
  @media (max-width: 760px) {
    .reveal { grid-template-columns: 1fr; }
  }
</style>
