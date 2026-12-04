<script lang="ts">
  /** 90-day lowest-price trend. Gaps (nothing for sale) break the line; a dashed line marks the ceiling. */
  let {
    points,
    ceiling = null,
    width = 120,
    height = 36,
  }: { points: { t: string; p: number | null }[]; ceiling?: number | null; width?: number; height?: number } = $props();

  const DAY = 86_400_000;
  const geo = $derived.by(() => {
    const vals = points.map((x) => x.p).filter((p): p is number => p !== null);
    if (!vals.length) return null;
    const now = Date.now();
    const t0 = now - 90 * DAY;
    let lo = Math.min(...vals, ceiling ?? Infinity);
    let hi = Math.max(...vals, ceiling ?? -Infinity);
    if (hi - lo < 1) {
      lo -= 1;
      hi += 1;
    }
    const pad = 3;
    const x = (t: string) => pad + ((Date.parse(t) - t0) / (now - t0)) * (width - pad * 2);
    const y = (p: number) => pad + (1 - (p - lo) / (hi - lo)) * (height - pad * 2);
    const segments: string[] = [];
    let cur: string[] = [];
    for (const pt of points) {
      if (pt.p === null) {
        if (cur.length) segments.push(cur.join(' '));
        cur = [];
      } else cur.push(`${x(pt.t).toFixed(1)},${y(pt.p).toFixed(1)}`);
    }
    if (cur.length) segments.push(cur.join(' '));
    const last = [...points].reverse().find((p) => p.p !== null)!;
    return { segments, ceilingY: ceiling != null ? y(ceiling) : null, lastX: x(last.t), lastY: y(last.p!) };
  });
</script>

<svg {width} {height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
  {#if geo}
    {#if geo.ceilingY !== null}
      <line x1="0" x2={width} y1={geo.ceilingY} y2={geo.ceilingY} class="ceil" />
    {/if}
    {#each geo.segments as s}
      {#if s.includes(' ')}<polyline points={s} />{/if}
    {/each}
    <circle cx={geo.lastX} cy={geo.lastY} r="2.5" />
  {:else}
    <line x1="0" x2={width} y1={height / 2} y2={height / 2} class="none" />
  {/if}
</svg>

<style>
  svg { display: block; overflow: visible; }
  polyline { fill: none; stroke: var(--amber); stroke-width: 1.6; stroke-linejoin: round; }
  circle { fill: var(--amber); }
  .ceil { stroke: var(--green); stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.7; }
  .none { stroke: var(--line); stroke-dasharray: 2 4; }
</style>
