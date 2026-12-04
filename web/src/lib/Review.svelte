<script lang="ts">
  import { api, roonArt } from './api';
  import { live } from './live.svelte';

  type Row = {
    release_id: number;
    roon_album_id: number;
    score: number;
    d_title: string;
    d_artist: string;
    year: number | null;
    label: string | null;
    catno: string | null;
    cover: string | null;
    r_title: string;
    r_artist: string;
    image_key: string;
  };

  let rows = $state<Row[]>([]);
  let loading = $state(true);

  async function load() {
    rows = await api('/api/review');
    loading = false;
  }
  $effect(() => {
    live.libraryVersion;
    load();
  });

  async function decide(r: Row, action: 'accept' | 'reject') {
    rows = rows.filter((x) => !(x.release_id === r.release_id && (action === 'accept' || x.roon_album_id === r.roon_album_id)));
    await api('/api/links', { json: { release_id: r.release_id, roon_album_id: r.roon_album_id, action } });
  }
</script>

<section class="review">
  <p class="intro">
    Possible matches between a record and an album in Roon, scored 0.75–0.9. Accept links them for Play in Roon;
    reject means the console never suggests that pair again.
  </p>
  {#if loading}
    <p class="muted">Loading…</p>
  {:else if !rows.length}
    <p class="muted">Nothing to review. New candidates appear here after a Discogs sync or Roon library scan.</p>
  {/if}
  {#each rows as r (r.release_id + ':' + r.roon_album_id)}
    <div class="pair">
      <div class="side">
        {#if r.cover}<img src={r.cover} alt="" />{:else}<div class="ph"></div>{/if}
        <div>
          <div class="tag">Discogs</div>
          <div class="t">{r.d_title}</div>
          <div class="a">{r.d_artist}</div>
          <div class="m">{[r.label, r.catno, r.year].filter(Boolean).join(' · ')}</div>
        </div>
      </div>
      <div class="score">{Math.round(r.score * 100)}%</div>
      <div class="side">
        {#if r.image_key}<img src={roonArt(r.image_key, 160)} alt="" />{:else}<div class="ph"></div>{/if}
        <div>
          <div class="tag">Roon</div>
          <div class="t">{r.r_title}</div>
          <div class="a">{r.r_artist}</div>
        </div>
      </div>
      <div class="btns">
        <button class="yes" onclick={() => decide(r, 'accept')}>Accept</button>
        <button onclick={() => decide(r, 'reject')}>Reject</button>
      </div>
    </div>
  {/each}
</section>

<style>
  .review { padding: 8px 20px 40px; max-width: 1100px; }
  .intro, .muted { color: var(--muted); font-size: 14px; }
  .pair {
    display: grid; grid-template-columns: 1fr auto 1fr auto; gap: 16px; align-items: center;
    padding: 14px; border: 1px solid var(--line); border-radius: 10px; margin-bottom: 10px; background: var(--panel);
  }
  .side { display: flex; gap: 12px; align-items: center; min-width: 0; }
  .side > div { min-width: 0; }
  img, .ph { width: 72px; height: 72px; border-radius: 3px; object-fit: cover; flex: none; background: #222; }
  .tag { font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); }
  .t { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .a, .m { color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .score { color: var(--amber); font-variant-numeric: tabular-nums; font-size: 14px; }
  .btns { display: flex; gap: 8px; }
  .btns button { min-height: 44px; padding: 0 16px; border-radius: 22px; border: 1px solid var(--line); background: transparent; }
  .btns .yes { background: var(--green); border-color: var(--green); color: var(--bg); font-weight: 600; }
  @media (max-width: 760px) {
    .pair { grid-template-columns: 1fr; }
  }
</style>
