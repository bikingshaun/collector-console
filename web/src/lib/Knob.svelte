<script lang="ts">
  import type { Volume } from './live.svelte';

  let {
    volume,
    onchange,
  }: { volume: Volume | null; onchange: (value: number) => void } = $props();

  const SWEEP = 270; // degrees from min to max
  const PX_PER_RANGE = 220; // vertical drag distance that covers the full range

  let dragging = $state(false);
  let local = $state<number | null>(null); // value shown while the user is turning it
  let startY = 0;
  let startValue = 0;
  let lastSent = 0;
  let pending: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const min = $derived(volume?.min ?? 0);
  const max = $derived(volume?.max ?? 100);
  const step = $derived(volume?.step || 1);
  const incremental = $derived(volume?.type === 'incremental');
  const value = $derived(local ?? volume?.value ?? min);
  const frac = $derived(incremental ? 0.5 : (value - min) / (max - min || 1));
  const angle = $derived(-SWEEP / 2 + frac * SWEEP);

  const snap = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));

  // Send at most ~12 times a second while turning, always sending the last value.
  function emit(v: number) {
    pending = v;
    const wait = 80 - (Date.now() - lastSent);
    if (wait <= 0) flush();
    else if (!timer) timer = setTimeout(flush, wait);
  }
  function flush() {
    timer = null;
    if (pending === null) return;
    lastSent = Date.now();
    onchange(pending);
    pending = null;
  }

  function down(e: PointerEvent) {
    if (!volume) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    dragging = true;
    startY = e.clientY;
    startValue = value;
  }
  function move(e: PointerEvent) {
    if (!dragging || !volume) return;
    if (incremental) return;
    const v = snap(startValue + ((startY - e.clientY) / PX_PER_RANGE) * (max - min));
    if (v !== local) {
      local = v;
      emit(v);
    }
  }
  function up() {
    if (!dragging) return;
    dragging = false;
    flush();
    // Hold the local value briefly so the knob doesn't jump back before Roon confirms.
    setTimeout(() => {
      if (!dragging) local = null;
    }, 600);
  }
  function wheel(e: WheelEvent) {
    if (!volume) return;
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    if (incremental) return onchange(dir);
    const v = snap((local ?? value) + dir * step);
    local = v;
    emit(v);
    clearTimeout(wheelIdle);
    wheelIdle = setTimeout(() => (local = null), 800);
  }
  let wheelIdle: ReturnType<typeof setTimeout>;

  function key(e: KeyboardEvent) {
    if (!volume) return;
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    if (incremental) return onchange(dir);
    onchange(snap(value + dir * step));
  }

  const label = $derived(
    !volume
      ? 'Fixed'
      : incremental
        ? '±'
        : volume.type === 'db'
          ? `${value > 0 ? '+' : ''}${Number(value.toFixed(1))} dB`
          : String(Math.round(value)),
  );

  const knurl = Array.from({ length: 60 }, (_, i) => i * 6);
  // Tick marks around the sweep
  const ticks = Array.from({ length: 28 }, (_, i) => -SWEEP / 2 + (i / 27) * SWEEP);
</script>

<div class="knob-wrap" class:disabled={!volume}>
  <div
    class="knob"
    role="slider"
    tabindex="0"
    aria-label="Volume"
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={value}
    aria-disabled={!volume}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
    onwheel={wheel}
    onkeydown={key}
  >
    <svg viewBox="-60 -60 120 120" aria-hidden="true">
      <defs>
        <radialGradient id="knob-sheen" cx="35%" cy="25%" r="80%">
          <stop offset="0" stop-color="#fff" stop-opacity="0.12" />
          <stop offset="0.6" stop-color="#fff" stop-opacity="0" />
        </radialGradient>
      </defs>
      {#each ticks as t}
        <line
          x1="0" y1="-54" x2="0" y2={-49}
          transform={`rotate(${t})`}
          class:lit={volume && !incremental && t <= angle}
        />
      {/each}
      <circle r="45" class="skirt" />
      {#each knurl as k}<line x1="0" y1="-44" x2="0" y2="-40" transform={`rotate(${k})`} class="knurl" />{/each}
      <circle r="38" class="face" />
      <circle r="38" class="sheen" />
      <g transform={`rotate(${angle})`}>
        <line x1="0" y1="-34" x2="0" y2="-22" class="pointer" />
      </g>
    </svg>
  </div>
  <div class="vol-readout" class:muted={volume?.is_muted}>{volume?.is_muted ? 'Muted' : label}</div>
</div>

<style>
  .knob-wrap { display: flex; flex-direction: column; align-items: center; gap: 4px; }
  .knob {
    width: 112px; height: 112px; touch-action: none; cursor: ns-resize; border-radius: 50%;
    outline: none;
  }
  .knob:focus-visible { box-shadow: 0 0 0 2px var(--amber); }
  .disabled .knob { cursor: default; opacity: 0.45; }
  svg { width: 100%; height: 100%; display: block; }
  line { stroke: #3a352c; stroke-width: 2.4; stroke-linecap: round; }
  line.lit { stroke: var(--amber); }
  .skirt { fill: #1a1814; stroke: #000; stroke-width: 1.5; }
  .knurl { stroke: #2e2a23; stroke-width: 1.2; }
  .face { fill: #26231d; stroke: #3c372e; stroke-width: 1; }
  .sheen { fill: url(#knob-sheen); pointer-events: none; }
  .pointer { stroke: var(--text); stroke-width: 3.5; }
  .vol-readout { font-family: var(--font-readout); font-size: 14px; color: var(--amber); text-shadow: 0 0 8px var(--amber-glow); }
  .vol-readout.muted { color: var(--red); text-shadow: none; }
</style>
