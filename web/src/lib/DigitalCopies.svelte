<script lang="ts">
  import { api, roonArt, type DigitalCopy } from './api';
  import { currentZone } from './live.svelte';

  let { release_id }: { release_id: number } = $props();

  let copies = $state<DigitalCopy[]>([]);
  let message = $state('');
  let busy = $state(false);
  let searching = $state(false);
  let q = $state('');
  let results = $state<{ id: number; title: string; artist: string; image_key: string }[]>([]);
  const zone = $derived(currentZone());

  $effect(() => {
    const id = release_id;
    message = '';
    searching = false;
    api<DigitalCopy[]>(`/api/releases/${id}/digital`).then((c) => (copies = c));
  });

  async function play(c?: DigitalCopy) {
    if (!zone) return;
    busy = true;
    message = '';
    try {
      const r = await api<{ playing: DigitalCopy }>('/api/play-digital', {
        json: { release_id, zone_id: zone.zone_id, roon_album_id: c?.roon_album_id },
      });
      message = `Playing “${r.playing.title}” on ${zone.display_name}`;
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function link(roon_album_id: number, action: 'prefer' | 'unlink') {
    const r = await api<{ digital: DigitalCopy[] }>('/api/links', { json: { release_id, roon_album_id, action } });
    copies = r.digital;
    searching = false;
  }

  let timer: ReturnType<typeof setTimeout>;
  function search() {
    clearTimeout(timer);
    timer = setTimeout(async () => (results = await api(`/api/roon/albums?q=${encodeURIComponent(q)}`)), 200);
  }
</script>

<div class="digital">
  <div class="head">Digital in Roon</div>
  {#if copies.length}
    <button class="play" disabled={busy || !zone} onclick={() => play()}>
      ▶ Play in Roon{zone ? ` · ${zone.display_name}` : ''}
    </button>
    <ul>
      {#each copies as c, i (c.roon_album_id)}
        <li>
          {#if c.image_key}<img src={roonArt(c.image_key, 160)} alt="" />{/if}
          <div class="ct">
            <div>{c.title}{i === 0 ? ' · plays first' : ''}</div>
            <div class="muted">{c.artist} · {c.status === 'auto' ? `matched ${Math.round(c.score * 100)}%` : c.status}</div>
          </div>
          {#if copies.length > 1 && i > 0}<button onclick={() => link(c.roon_album_id, 'prefer')}>Prefer</button>{/if}
          <button onclick={() => play(c)} disabled={busy || !zone} aria-label="Play this copy">▶</button>
          <button onclick={() => link(c.roon_album_id, 'unlink')}>Unlink</button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="muted">No digital copy linked.</p>
  {/if}
  {#if message}<p class="msg">{message}</p>{/if}

  {#if searching}
    <input placeholder="Search Roon albums…" bind:value={q} oninput={search} />
    <ul>
      {#each results as a (a.id)}
        <li>
          {#if a.image_key}<img src={roonArt(a.image_key, 160)} alt="" />{/if}
          <div class="ct"><div>{a.title}</div><div class="muted">{a.artist}</div></div>
          <button onclick={() => link(a.id, 'prefer')}>Link</button>
        </li>
      {/each}
    </ul>
  {:else}
    <button class="ghost" onclick={() => (searching = true)}>Link a Roon album by hand…</button>
  {/if}
</div>

<style>
  .digital { margin-top: 20px; border-top: 1px solid var(--line); padding-top: 16px; }
  .head { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); margin-bottom: 10px; }
  .play {
    width: 100%; min-height: 52px; border-radius: 26px; border: 0; background: var(--amber); color: var(--bg); font-weight: 650; font-size: 15px;
  }
  .play:disabled { opacity: 0.4; }
  ul { list-style: none; padding: 0; margin: 12px 0 0; display: flex; flex-direction: column; gap: 8px; }
  li { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  li img { width: 44px; height: 44px; border-radius: 3px; object-fit: cover; }
  .ct { flex: 1; min-width: 0; }
  .ct div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  li button, .ghost {
    min-height: 44px; min-width: 44px; padding: 0 12px; border-radius: 22px; border: 1px solid var(--line); background: transparent; font-size: 12px;
  }
  .ghost { margin-top: 12px; border-style: dashed; color: var(--muted); }
  input {
    width: 100%; margin-top: 12px; min-height: 44px; padding: 0 14px; border-radius: 22px; border: 1px solid var(--line);
    background: var(--bg); color: var(--text);
  }
  .muted { color: var(--muted); }
  .msg { color: var(--muted); font-size: 13px; }
</style>
