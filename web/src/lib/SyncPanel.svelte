<script lang="ts">
  import { duration, n, type SyncProgress } from './api';

  let { progress }: { progress: SyncProgress } = $props();

  const GAP = 1.15; // seconds per Discogs request

  const fraction = $derived.by(() => {
    const total = progress.estimate?.seconds;
    if (!total) return 0;
    return Math.min(0.99, Math.max(0.01, 1 - progress.etaSeconds / total));
  });

  const rows = $derived([
    { label: 'Collection', s: progress.steps.collection, total: progress.totals?.collection },
    { label: 'Want list', s: progress.steps.wants, total: progress.totals?.wants },
    { label: 'Covers', s: progress.steps.covers, total: progress.estimate?.covers },
    { label: 'Pressing details', s: progress.steps.details, total: progress.estimate?.detailCalls, slow: true },
  ]);
</script>

<section class="panel" aria-live="polite">
  <div class="head">
    <span class="led green"></span>
    <strong>{progress.firstSync ? 'First sync from Discogs' : 'Syncing with Discogs'}</strong>
    {#if progress.estimate}
      <span class="muted">· {duration(progress.etaSeconds)} left</span>
    {/if}
  </div>

  {#if progress.totals && progress.estimate}
    <p class="est">
      {n(progress.totals.collection)} records and {n(progress.totals.wants)} wants: {duration(progress.estimate.seconds)} in all.
      Discogs allows about 50 requests a minute, and every record's pressing details need one, so a big collection takes a while
      the first time. Later syncs only fetch what's new.
    </p>
  {:else}
    <p class="est">Counting your records to estimate how long this will take…</p>
  {/if}

  <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(fraction * 100)}>
    <span style="width: {fraction * 100}%"></span>
  </div>

  <div class="rows">
    {#each rows as r (r.label)}
      {@const total = r.s.total ?? r.total ?? null}
      {@const done = total !== null && r.s.done >= total && (r.s.total !== null || total === 0)}
      <div class="row" class:done>
        <span>{r.label}</span>
        <span class="readout">{n(r.s.done)} / {n(total)}</span>
        <span class="muted small">
          {#if done}done{:else if r.slow && total}{duration((total - r.s.done) * GAP)} left{/if}
        </span>
      </div>
    {/each}
  </div>

  {#if progress.stalled}
    <p class="warn">
      No progress for {Math.round(progress.stalled.seconds / 60)} min: {progress.stalled.reason}. The sync keeps retrying on
      its own; nothing has been lost.
    </p>
  {:else if progress.waiting}
    <p class="muted small">Pausing: {progress.waiting.reason} (retrying in {progress.waiting.retryInSeconds} s).</p>
  {/if}

  <p class="muted small">
    {duration(progress.elapsedSeconds).replace('about ', '')} so far. You can close this page; syncing carries on in the background.
    Your collection and want list appear as soon as they're downloaded, and pressing details fill in after.
  </p>
</section>

<style>
  .panel {
    margin: 14px 20px 0; padding: 14px 16px; border-radius: 12px; background: var(--panel);
    box-shadow: inset 0 1px 0 var(--metal-hi);
  }
  .head { display: flex; align-items: center; gap: 8px; font-size: 14px; }
  .est { margin: 8px 0 12px; line-height: 1.5; font-size: 13px; color: var(--text); }
  .bar { height: 6px; border-radius: 3px; background: var(--metal-lo); overflow: hidden; }
  .bar span { display: block; height: 100%; background: var(--amber); box-shadow: 0 0 8px var(--amber-glow); transition: width 0.6s; }
  .rows { display: grid; gap: 4px; margin: 12px 0 8px; }
  .row { display: grid; grid-template-columns: 140px 130px 1fr; gap: 8px; font-size: 13px; align-items: baseline; }
  .row.done { opacity: 0.55; }
  .muted { color: var(--muted); }
  .small { font-size: 12px; line-height: 1.5; }
  .warn { color: var(--red); font-size: 13px; line-height: 1.5; }
  @media (max-width: 560px) {
    .row { grid-template-columns: 1fr auto; }
    .row .small { grid-column: 1 / -1; }
  }
</style>
