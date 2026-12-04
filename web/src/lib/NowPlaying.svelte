<script lang="ts">
  import { onMount } from 'svelte';
  import Knob from './Knob.svelte';
  import { currentZone, live, selectZone, send, type Zone } from './live.svelte';

  const zone = $derived<Zone | undefined>(currentZone());
  const np = $derived(zone?.now_playing ?? null);
  const volume = $derived(zone?.outputs.find((o) => o.volume)?.volume ?? null);

  // Keep the selected zone's chip visible in the scrolling zone row.
  let zoneRow = $state<HTMLDivElement>();
  $effect(() => {
    const id = zone?.zone_id;
    if (!zoneRow || !id) return;
    zoneRow.querySelector<HTMLElement>(`[data-zone="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  const pick = selectZone;

  // Collapsed to a slim bar; remembered per device.
  const MINI_KEY = 'cc.np.mini';
  let mini = $state((() => { try { return localStorage.getItem(MINI_KEY) === '1'; } catch { return false; } })());
  function toggleMini() {
    mini = !mini;
    try { localStorage.setItem(MINI_KEY, mini ? '1' : '0'); } catch {}
  }

  // Smooth progress between Roon's once-a-second seek reports.
  let tick = $state(performance.now());
  onMount(() => {
    let raf = 0;
    const loop = () => {
      tick = performance.now();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  });

  let scrubbing = $state<number | null>(null);
  const position = $derived.by(() => {
    if (scrubbing !== null) return scrubbing;
    if (!zone || !np || np.seek_position == null) return 0;
    const extra = zone.state === 'playing' ? (tick - (live.seekAt[zone.zone_id] ?? tick)) / 1000 : 0;
    return Math.min(np.length ?? Infinity, np.seek_position + Math.max(0, extra));
  });
  const frac = $derived(np?.length ? position / np.length : 0);

  let bar = $state<HTMLDivElement>()!;
  const posFrom = (e: PointerEvent) => {
    const r = bar.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (np?.length ?? 0);
  };
  function scrubDown(e: PointerEvent) {
    if (!zone?.is_seek_allowed || !np?.length) return;
    bar.setPointerCapture(e.pointerId);
    scrubbing = posFrom(e);
  }
  function scrubMove(e: PointerEvent) {
    if (scrubbing !== null) scrubbing = posFrom(e);
  }
  function scrubUp() {
    if (scrubbing === null || !zone) return;
    send({ type: 'seek', zone_id: zone.zone_id, seconds: scrubbing });
    // Keep showing the target until Roon reports the new position.
    const target = scrubbing;
    if (np) np.seek_position = target;
    live.seekAt[zone.zone_id] = performance.now();
    scrubbing = null;
  }

  const control = (c: string) => zone && send({ type: 'control', zone_id: zone.zone_id, control: c });
  const setVolume = (value: number) => zone && send({ type: 'volume', zone_id: zone.zone_id, value });
  const toggleMute = () => zone && send({ type: 'mute', zone_id: zone.zone_id, mute: !volume?.is_muted });

  const fmt = (s: number) => {
    s = Math.max(0, Math.floor(s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
</script>

<section class="np faceplate" class:mini={mini && live.roon.state === 'paired' && !!zone}>
  {#if live.roon.state !== 'paired'}
    <div class="empty">
      <div class="title">Waiting for Roon</div>
      <div class="muted">
        {live.connected ? 'Enable “Collector Console” in Roon → Settings → Extensions.' : 'Connecting to the console…'}
      </div>
    </div>
  {:else if !zone}
    <div class="empty"><div class="title">No zones</div><div class="muted">Roon reports no active zones.</div></div>
  {:else if mini}
    <div class="art">
      {#if np?.image_key}<img src={`/api/roon/image/${np.image_key}?size=160`} alt="" />{:else}<div class="noart"></div>{/if}
    </div>
    <div class="mid">
      {#if np}
        <div class="track">{np.title}</div>
        <div class="sub">{np.artist}{np.album ? ` — ${np.album}` : ''} · {zone.display_name}</div>
      {:else}
        <div class="track muted">Nothing playing</div>
        <div class="sub">{zone.display_name}</div>
      {/if}
    </div>
    <div class="transport">
      <button aria-label="Previous" disabled={!zone.is_previous_allowed} onclick={() => control('previous')}>
        <svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z" /></svg>
      </button>
      <button class="main" aria-label={zone.state === 'playing' ? 'Pause' : 'Play'}
        disabled={!zone.is_play_allowed && !zone.is_pause_allowed} onclick={() => control('playpause')}>
        {#if zone.state === 'playing'}
          <svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
        {:else}
          <svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z" /></svg>
        {/if}
      </button>
      <button aria-label="Next" disabled={!zone.is_next_allowed} onclick={() => control('next')}>
        <svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z" /></svg>
      </button>
    </div>
    <button class="fold" aria-label="Expand player" aria-expanded="false" onclick={toggleMini}>
      <svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" /></svg>
    </button>
    <div class="miniline"><div style:width={`${frac * 100}%`}></div></div>
  {:else}
    <div class="art">
      {#if np?.image_key}
        <img src={`/api/roon/image/${np.image_key}?size=400`} alt="" />
      {:else}
        <div class="noart"></div>
      {/if}
    </div>

    <div class="mid">
      <div class="top">
        <div class="zones" role="tablist" aria-label="Zone" bind:this={zoneRow}>
          {#each live.zones as z (z.zone_id)}
            <button role="tab" data-zone={z.zone_id} aria-selected={z.zone_id === zone.zone_id} class:on={z.zone_id === zone.zone_id} onclick={() => pick(z.zone_id)}>
              <span class="led" class:green={z.state === 'playing'}></span>{z.display_name}
            </button>
          {/each}
        </div>
        <button class="fold" aria-label="Minimize player" aria-expanded="true" onclick={toggleMini}>
          <svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6" /></svg>
        </button>
      </div>

      {#if np}
        <div class="track">{np.title}</div>
        <div class="sub">{np.artist}{np.album ? ` — ${np.album}` : ''}</div>
      {:else}
        <div class="track muted">Nothing playing</div>
        <div class="sub">&nbsp;</div>
      {/if}

      <div class="progress">
        <span class="time readout">{fmt(position)}</span>
        <div
          class="bar"
          class:seekable={zone.is_seek_allowed && !!np?.length}
          bind:this={bar}
          role="slider"
          tabindex="-1"
          aria-label="Position"
          aria-valuemin={0}
          aria-valuemax={np?.length ?? 0}
          aria-valuenow={Math.round(position)}
          onpointerdown={scrubDown}
          onpointermove={scrubMove}
          onpointerup={scrubUp}
          onpointercancel={() => (scrubbing = null)}
        >
          <div class="fill" style:width={`${frac * 100}%`}></div>
          <div class="thumb" style:left={`${frac * 100}%`}></div>
        </div>
        <span class="time readout">{np?.length ? fmt(np.length) : '–:––'}</span>
      </div>

      <div class="transport">
        <button aria-label="Previous" disabled={!zone.is_previous_allowed} onclick={() => control('previous')}>
          <svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z" /></svg>
        </button>
        <button class="main" aria-label={zone.state === 'playing' ? 'Pause' : 'Play'}
          disabled={!zone.is_play_allowed && !zone.is_pause_allowed} onclick={() => control('playpause')}>
          {#if zone.state === 'playing'}
            <svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>
          {:else}
            <svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z" /></svg>
          {/if}
        </button>
        <button aria-label="Next" disabled={!zone.is_next_allowed} onclick={() => control('next')}>
          <svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z" /></svg>
        </button>
        {#if live.lastError}<span class="err">{live.lastError}</span>{/if}
      </div>
    </div>

    <div class="vol">
      <Knob {volume} onchange={setVolume} />
      {#if volume}
        <button class="mute" class:on={volume.is_muted} onclick={toggleMute}>{volume.is_muted ? 'Unmute' : 'Mute'}</button>
      {/if}
    </div>
  {/if}
</section>

<style>
  .np {
    display: grid; grid-template-columns: auto 1fr auto; gap: 26px; align-items: center;
    padding: 18px 24px;
  }
  .empty { grid-column: 1 / -1; padding: 18px 0; }
  .empty .title { font-weight: 600; margin-bottom: 4px; }
  .muted { color: var(--muted); }
  .art img, .noart {
    width: 176px; height: 176px; display: block; border-radius: 2px; object-fit: cover;
    background: var(--panel); box-shadow: 0 0 0 1px #000, 0 12px 30px rgb(0 0 0 / 0.7);
  }
  .mid { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
  .top { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 6px; }
  .zones { flex: 1; min-width: 0; display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; }
  .fold {
    flex: none; width: 44px; height: 44px; border-radius: 50%; border: 1px solid var(--line); background: transparent;
    display: grid; place-items: center; color: var(--muted);
  }
  .fold svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

  /* Minimized: one slim row */
  .np.mini { position: relative; grid-template-columns: auto 1fr auto auto; gap: 14px; padding: 8px 16px 10px; }
  .mini .art img, .mini .noart { width: 52px; height: 52px; box-shadow: 0 0 0 1px #000; }
  .mini .mid { gap: 2px; }
  .mini .track { font-size: 16px; }
  .mini .sub { font-size: 13px; }
  .mini .transport { gap: 8px; }
  .mini .transport button { width: 44px; height: 44px; }
  .mini .transport button.main { width: 48px; height: 48px; }
  .mini .transport svg { width: 18px; height: 18px; }
  .miniline { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: #2e2a22; }
  .miniline div { height: 100%; background: var(--amber); }
  .zones button {
    flex: none; min-height: 36px; padding: 0 12px; border-radius: 18px; border: 1px solid var(--line);
    background: transparent; font-size: 12px; letter-spacing: 0.04em; display: flex; align-items: center; gap: 6px;
  }
  .zones button { min-height: 44px; color: var(--muted); }
  .zones button.on { border-color: #4a3b1c; color: var(--amber); background: rgb(242 169 59 / 0.06); }
  .track { font-size: 24px; font-weight: 650; font-family: var(--font-display); letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .progress { display: flex; align-items: center; gap: 12px; margin-top: 6px; }
  .time { font-size: 13px; width: 44px; }
  .time:last-child { text-align: right; }
  .bar { position: relative; flex: 1; height: 44px; touch-action: none; }
  .bar::before {
    content: ''; position: absolute; left: 0; right: 0; top: 20px; height: 4px; border-radius: 2px; background: #2e2a22;
  }
  .fill { position: absolute; left: 0; top: 20px; height: 4px; border-radius: 2px; background: var(--amber); }
  .thumb {
    position: absolute; top: 15px; width: 14px; height: 14px; margin-left: -7px; border-radius: 50%;
    background: var(--text); opacity: 0;
  }
  .seekable { cursor: pointer; }
  .seekable .thumb { opacity: 1; }
  .transport { display: flex; align-items: center; gap: 10px; }
  .transport button {
    width: 54px; height: 54px; border-radius: 50%; border: 0; display: grid; place-items: center;
    background: linear-gradient(180deg, #2c2922, #17150f);
    box-shadow: inset 0 1px 0 var(--metal-hi), 0 0 0 1px #000, 0 4px 10px rgb(0 0 0 / 0.5);
  }
  .transport button:active { transform: translateY(1px); box-shadow: inset 0 1px 3px rgb(0 0 0 / 0.6), 0 0 0 1px #000; }
  .transport button.main { width: 66px; height: 66px; background: linear-gradient(180deg, #f6efe0, #cfc6b3); }
  .transport button.main svg { fill: #15130f; }
  .transport button:disabled { opacity: 0.35; cursor: default; }
  .transport svg { width: 22px; height: 22px; fill: var(--text); }
  .err { color: var(--red); font-size: 13px; margin-left: 8px; }
  .vol { display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .mute {
    min-height: 44px; padding: 0 16px; border-radius: 22px; border: 1px solid var(--line); background: transparent; font-size: 12px;
  }
  .mute.on { border-color: var(--red); color: var(--red); }
  @media (max-width: 700px) {
    .np:not(.mini) { grid-template-columns: auto 1fr; }
    .mini .transport button:first-child { display: none; }
    .np:not(.mini) .art img, .np:not(.mini) .noart { width: 96px; height: 96px; }
    .vol { grid-column: 1 / -1; flex-direction: row; justify-content: center; }
  }
</style>
