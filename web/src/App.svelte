<script lang="ts">
  import SpinNext from './lib/SpinNext.svelte';
  import WantList from './lib/WantList.svelte';
  import Sellers from './lib/Sellers.svelte';
  import Collection from './lib/Collection.svelte';
  import Settings from './lib/Settings.svelte';
  import Setup from './lib/Setup.svelte';
  import SyncPanel from './lib/SyncPanel.svelte';
  import { live } from './lib/live.svelte';
  import { api, ago, duration, type SyncProgress } from './lib/api';

  type Status = {
    tokenConfigured: boolean;
    connected: boolean;
    needsSetup: boolean;
    tokenError: string | null;
    tokenSource: 'env' | 'settings' | null;
    username: string | null;
    syncing: boolean;
    progress: SyncProgress | null;
    counts: { collection: number; wants: number; detailsPending: number; alerts: number };
    lastRuns: { kind: string; status: string; finished_at: string | null }[];
  };
  type Tab = 'spin' | 'collection' | 'wants' | 'sellers' | 'settings';

  let tab = $state<Tab>('spin');
  try {
    const saved = localStorage.getItem('cc.tab') as Tab | null;
    if (saved && ['spin', 'collection', 'wants', 'sellers', 'settings'].includes(saved)) tab = saved;
  } catch {}
  // Bumped on every tap of the Want list tab so the view remounts on Albums.
  let wantsKey = $state(0);
  function go(t: Tab) {
    tab = t;
    try {
      localStorage.setItem('cc.tab', t);
      if (t === 'wants') localStorage.setItem('cc.wants.view', 'albums');
    } catch {}
    if (t === 'wants') wantsKey++;
    window.scrollTo({ top: 0 });
    showActiveTab();
  }

  /** On a phone the tab bar scrolls: keep the current tab in view. */
  function showActiveTab() {
    requestAnimationFrame(() => document.querySelector('.tabs button.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }
  // Once, when the tabs first appear (not on every status poll, which would fight the user's scrolling).
  let tabsShown = false;
  $effect(() => {
    if (!tabsShown && status && !status.needsSetup) {
      tabsShown = true;
      showActiveTab();
    }
  });

  let status = $state<Status | null>(null);
  let error = $state('');
  const lastCollection = $derived(status?.lastRuns.find((r) => r.kind === 'collection'));

  async function loadStatus() {
    try {
      status = await api<Status>('/api/status');
      error = '';
    } catch (e) {
      error = String(e);
    }
  }
  async function syncNow() {
    try {
      await api('/api/sync', { method: 'POST' });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    loadStatus();
  }

  $effect(() => {
    live.libraryVersion;
    loadStatus();
  });
  // Poll faster while a sync runs so the progress panel moves.
  const pollMs = $derived(status?.syncing ? 3000 : 15000);
  $effect(() => {
    const t = setInterval(loadStatus, pollMs);
    return () => clearInterval(t);
  });

  const TABS: { id: Tab; label: string }[] = [
    { id: 'spin', label: 'Spin Next' },
    { id: 'collection', label: 'Collection' },
    { id: 'wants', label: 'Want list' },
    { id: 'sellers', label: 'Sellers' },
    { id: 'settings', label: 'Settings' },
  ];
  const countFor = (t: Tab) =>
    t === 'collection' ? status?.counts.collection : t === 'wants' ? status?.counts.wants : undefined;
  const badgeFor = (t: Tab) => (t === 'wants' ? status?.counts.alerts : 0);
</script>

{#if status?.needsSetup}
  <header class="faceplate">
    <div class="brand">
      <span class="mark" aria-hidden="true"></span>
      <span>Collector<br />Console</span>
    </div>
  </header>
  <Setup tokenError={status.tokenError} envLocked={status.tokenSource === 'env'} onDone={loadStatus} />
{:else}
<header class="faceplate">
  <div class="brand">
    <span class="mark" aria-hidden="true"></span>
    <span>Collector<br />Console</span>
  </div>
  <div class="tabs" role="tablist" aria-label="Section">
    {#each TABS as t (t.id)}
      <button role="tab" aria-selected={tab === t.id} class:on={tab === t.id} onclick={() => go(t.id)}>
        <span class="led" class:on={tab === t.id}></span>
        <span class="lbl">{t.label}</span>
        {#if countFor(t.id) !== undefined}<span class="n">{countFor(t.id)}</span>{/if}
        {#if badgeFor(t.id)}<b class="badge" class:green={t.id === 'wants'}>{badgeFor(t.id)}</b>{/if}
      </button>
    {/each}
  </div>
  <div class="sync">
    <span class="led" class:green={!!status?.syncing} class:red={lastCollection?.status === 'error'}></span>
    <span class="state">
      {#if status?.syncing}
        Syncing{status.progress?.estimate ? ` · ${duration(status.progress.etaSeconds)} left` : '…'}
      {:else}
        Synced {ago(lastCollection?.finished_at)}{#if lastCollection?.status === 'error'} · failed{/if}
      {/if}
    </span>
    <button class="pill" onclick={syncNow} disabled={status?.syncing || !status?.connected}>Sync</button>
  </div>
</header>

{#if error}<p class="warn pad">{error}</p>{/if}
{#if status?.syncing && status.progress}<SyncPanel progress={status.progress} />{/if}

{#if tab === 'spin'}
  <SpinNext />
{:else if tab === 'collection'}
  <Collection />
{:else if tab === 'wants'}
  {#key wantsKey}<WantList />{/key}
{:else if tab === 'sellers'}
  <Sellers />
{:else}
  <Settings onChanged={loadStatus} />
{/if}
{/if}

<footer class="attrib">
  Data provided by <a href="https://www.discogs.com" target="_blank" rel="noreferrer">Discogs</a>. Collector Console is not
  affiliated with or endorsed by Discogs.
</footer>

<style>
  header {
    position: sticky; top: 0; z-index: 10;
    display: flex; align-items: center; gap: 22px;
    padding: 10px 20px;
  }
  .brand {
    display: flex; align-items: center; gap: 10px; font-size: 10.5px; line-height: 1.15; font-weight: 700;
    letter-spacing: 0.2em; text-transform: uppercase; color: var(--muted);
  }
  .mark {
    width: 26px; height: 26px; border-radius: 50%;
    background: repeating-radial-gradient(circle, #0c0c0c 0 1.5px, #1d1d1d 1.5px 3px);
    box-shadow: inset 0 0 0 8px #0d0d0d, inset 0 0 0 9.5px var(--amber), 0 0 0 1px #000;
  }
  .tabs { display: flex; gap: 4px; padding: 4px; border-radius: 26px; background: var(--metal-lo); box-shadow: inset 0 1px 3px rgb(0 0 0 / 0.7), 0 1px 0 #24211b; }
  .tabs button {
    white-space: nowrap; flex: 0 0 auto;
    min-height: 44px; padding: 0 16px; border-radius: 22px; border: 0; background: transparent;
    display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 14px; font-weight: 550;
  }
  .tabs button.on {
    color: var(--text);
    background: linear-gradient(180deg, #2c2922, #1d1a15);
    box-shadow: inset 0 1px 0 var(--metal-hi), 0 2px 6px rgb(0 0 0 / 0.5);
  }
  .n { font-family: var(--font-readout); font-size: 12px; opacity: 0.6; }
  .badge {
    min-width: 20px; padding: 1px 6px; border-radius: 10px; background: var(--amber); color: var(--bg);
    font-size: 11px; text-align: center;
  }
  .badge.green { background: var(--green); }
  .sync { margin-left: auto; display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--muted); }
  .pill {
    min-height: 44px; padding: 0 18px; border-radius: 22px; border: 1px solid #4a3b1c; background: transparent; color: var(--amber);
    font-size: 13px;
  }
  .pill:disabled { opacity: 0.35; cursor: default; }
  .warn { color: var(--red); }
  .pad { padding: 0 20px; }
  .attrib { padding: 28px 20px 36px; text-align: center; font-size: 12px; color: var(--muted); }
  .attrib a { color: var(--muted); text-decoration: underline; }
  /* Never let the tabs push the page wider than the screen: they scroll inside the header instead. */
  .tabs { min-width: 0; overflow-x: auto; scrollbar-width: none; }
  .tabs::-webkit-scrollbar { display: none; }
  @media (max-width: 1000px) {
    .state { display: none; }
    /* iPad portrait: five tabs and Sync need the room the wordmark takes. */
    .brand { display: none; }
  }
  @media (max-width: 760px) {
    header { flex-wrap: wrap; gap: 10px; }
    .brand { display: none; }
    /* Five tabs don't fit a phone: scroll sideways, with a fade at the edge to show there's more. */
    .tabs {
      order: 2; width: 100%; overflow-x: auto; scrollbar-width: none;
      -webkit-mask-image: linear-gradient(90deg, #000 85%, transparent);
      mask-image: linear-gradient(90deg, #000 85%, transparent);
    }
    .tabs::-webkit-scrollbar { display: none; }
    .tabs button { padding: 0 12px; }
    .n { display: none; }
  }
</style>
