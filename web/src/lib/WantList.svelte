<script lang="ts">
  import { api, ago } from './api';
  import { live } from './live.svelte';
  import Sparkline from './Sparkline.svelte';
  import Empty from './Empty.svelte';

  type Offer = {
    listing_id: number;
    want_release_id: number;
    seller: string;
    seller_name: string | null;
    tier: string;
    local: boolean;
    rating_pct: number | null;
    exact: boolean;
    description: string;
    format: string | null;
    year: number | null;
    condition: string | null;
    sleeve_condition: string | null;
    comments: string | null;
    price: number;
    currency: string;
    shipping: number;
    landed: number;
    shipping_estimate: boolean;
    free_shipping: boolean;
    uri: string | null;
    first_seen: string;
    copies: number;
  };
  type Want = {
    release_id: number;
    title: string;
    artist: string;
    year: number | null;
    label: string | null;
    catno: string | null;
    country: string | null;
    format_notes: string | null;
    notes: string | null;
    cover: string | null;
    tier: 'essential' | 'high' | 'when_ready' | null;
    ceiling: number | null;
    ceiling_currency: string | null;
    ceiling_mismatch: boolean;
    lowest: number | null;
    currency: string | null;
    num_for_sale: number | null;
    checked_at: string | null;
    under: boolean;
    alert: boolean;
    listing: string;
    history: { t: string; p: number | null; n: number }[];
    curated: { best: Offer | null; exact: number; other: number; sellers: number } | null;
  };
  type PriceStatus = {
    sweeping: boolean;
    ntfyConfigured: boolean;
    currency: string;
    shopUrl: string;
    intervalHours: number;
    last: { finished_at: string | null; status: string; items: number; remote_total: number; error: string | null } | null;
    unseenAlerts: number;
  };
  type Basket = {
    seller: string;
    seller_name: string | null;
    tier: string;
    local: boolean;
    rating_pct: number | null;
    picks: Offer[];
    basket: { items: number; subtotal: number; shipping: number; total: number; estimate: boolean; free: boolean; toFree: number | null };
    separately: number;
  };

  const TIERS = [
    { id: 'essential', label: 'Essential' },
    { id: 'high', label: 'High Priority' },
    { id: 'when_ready', label: 'When Ready' },
  ] as const;
  const SELLER_TIER: Record<string, string> = { go_to: 'Go-to', local: 'Local', specialist: 'Specialist' };

  let wants = $state<Want[]>([]);
  let loaded = $state(false);
  let status = $state<PriceStatus | null>(null);
  let baskets = $state<Basket[]>([]);
  let query = $state('');
  let error = $state('');
  let view = $state<'albums' | 'sellers'>('albums');
  try {
    if (localStorage.getItem('cc.wants.view') === 'sellers') view = 'sellers';
  } catch {}
  $effect(() => {
    try {
      localStorage.setItem('cc.wants.view', view);
    } catch {}
  });

  let openId = $state<number | null>(null);
  let offers = $state<{ exact: Offer[]; other: Offer[] } | null>(null);
  const open = $derived(wants.find((w) => w.release_id === openId) ?? null);

  async function load() {
    try {
      [wants, status, baskets] = await Promise.all([
        api<Want[]>('/api/wants'),
        api<PriceStatus>('/api/prices/status'),
        api<Basket[]>('/api/sellers/baskets'),
      ]);
      loaded = true;
    } catch (e) {
      error = String(e);
    }
  }
  $effect(() => {
    live.libraryVersion;
    load();
  });
  $effect(() => {
    if (!status?.sweeping) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  });
  $effect(() => {
    const id = openId;
    offers = null;
    if (id == null) return;
    api<{ exact: Offer[]; other: Offer[] }>(`/api/wants/${id}/offers`)
      .then((o) => {
        if (openId === id) offers = o;
      })
      .catch((e) => (error = String(e)));
  });

  const hay = (w: Want) => `${w.artist} ${w.title} ${w.label} ${w.catno}`.toLowerCase();
  const filtered = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return q ? wants.filter((w) => hay(w).includes(q)) : wants;
  });
  const under = $derived(filtered.filter((w) => w.under));
  const groups = $derived([
    ...TIERS.map((t) => ({ ...t, rows: filtered.filter((w) => w.tier === t.id && !w.under) })),
    { id: null, label: 'No tier yet', rows: filtered.filter((w) => !w.tier && !w.under) },
  ]);
  const byId = $derived(new Map(wants.map((w) => [w.release_id, w])));
  const shownBaskets = $derived.by(() => {
    const q = query.trim().toLowerCase();
    if (!q) return baskets;
    return baskets
      .map((b) => ({ ...b, picks: b.picks.filter((p) => byId.get(p.want_release_id) && hay(byId.get(p.want_release_id)!).includes(q)) }))
      .filter((b) => b.picks.length);
  });
  const withCurated = $derived(wants.filter((w) => w.curated?.best).length);

  const money = (v: number | null | undefined, c?: string | null) =>
    v == null ? '–' : new Intl.NumberFormat('en-US', { style: 'currency', currency: c || status?.currency || 'USD' }).format(v);
  const cond = (c: string | null) => (c ? (c.match(/\(([^)]+)\)/)?.[1] ?? c) : '');

  async function save(w: Want, patch: { tier?: Want['tier']; ceiling?: number | null }) {
    try {
      const r = await api<{ tier: Want['tier']; ceiling: number | null }>(`/api/wants/${w.release_id}`, { method: 'PUT', json: patch });
      w.tier = r.tier;
      w.ceiling = r.ceiling;
      w.ceiling_currency = r.ceiling == null ? null : (status?.currency ?? w.currency);
      w.ceiling_mismatch = w.ceiling != null && w.currency != null && w.ceiling_currency !== w.currency;
      w.under = w.ceiling != null && w.lowest != null && !w.ceiling_mismatch && w.lowest <= w.ceiling;
      error = '';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  function ceilingInput(w: Want, value: string) {
    const v = value.trim().replace(/[$,]/g, '');
    save(w, { ceiling: v === '' ? null : Number(v) });
  }
  async function checkNow() {
    await api('/api/prices/check', { method: 'POST' });
    await load();
  }
  async function markSeen() {
    await api('/api/alerts/seen', { method: 'POST', json: {} });
    await load();
  }
  const trend = (w: Want) => {
    const ps = w.history.map((h) => h.p).filter((p): p is number => p !== null);
    if (ps.length < 2) return '';
    const d = ps[ps.length - 1] - ps[0];
    return Math.abs(d) < 0.5 ? '' : d < 0 ? '↓' : '↑';
  };
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') openId = null;
  }
</script>

<svelte:window onkeydown={onKey} />

<section class="wants">
  <div class="bar">
    <input type="search" placeholder="Search the want list…" bind:value={query} />
    <div class="seg" role="tablist" aria-label="View">
      <button role="tab" aria-selected={view === 'albums'} class:on={view === 'albums'} onclick={() => (view = 'albums')}>Albums</button>
      <button role="tab" aria-selected={view === 'sellers'} class:on={view === 'sellers'} onclick={() => (view = 'sellers')}>
        By seller {#if baskets.length}<i>{baskets.length}</i>{/if}
      </button>
    </div>
    {#if status?.unseenAlerts}<button class="pill alert" onclick={markSeen}>{status.unseenAlerts} new · mark seen</button>{/if}
    <a class="pill" href={status?.shopUrl ?? 'https://www.discogs.com/sell/mywants'} target="_blank" rel="noreferrer">Shop my wants ↗</a>
    <button class="pill" onclick={checkNow} disabled={status?.sweeping}>Check prices</button>
  </div>
  <p class="status muted">
    {#if status?.sweeping}
      <span class="live">Checking prices…</span>
    {:else}
      Prices checked {ago(status?.last?.finished_at)} · every {status?.intervalHours ?? 6} h
      {#if status?.last?.status === 'error'}<b class="warn"> · last check failed</b>{/if}
    {/if}
    {#if status && !status.ntfyConfigured} · push alerts off (add an ntfy topic in Settings){/if}
    · {withCurated} of {wants.length} in stock at curated sellers
  </p>
  {#if error}<p class="warn">{error}</p>{/if}

  {#snippet card(w: Want)}
    <button class="card" class:under={w.under} class:alert={w.alert} onclick={() => (openId = w.release_id)}>
      {#if w.cover}<img src={w.cover} alt="" loading="lazy" />{:else}<div class="ph"></div>{/if}
      <div class="what">
        <div class="t">{w.title}</div>
        <div class="a">{w.artist}</div>
        <div class="m">{[w.label, w.catno, w.country, w.year].filter(Boolean).join(' · ')}</div>
        <div class="nums">
          <span class="lo" title="Lowest asking price worldwide">{money(w.lowest, w.currency)}<span class="tr">{trend(w)}</span></span>
          <span class="muted">{w.num_for_sale == null ? 'not checked' : `${w.num_for_sale} for sale`}</span>
          {#if w.ceiling != null}
            <span class="ceil-tag" class:stale={w.ceiling_mismatch} title={w.ceiling_mismatch ? 'Set in another currency: re-enter it to alert again' : ''}
              >≤ {money(w.ceiling, w.ceiling_currency ?? w.currency)}{#if w.ceiling_mismatch} ⚠{/if}</span
            >
          {/if}
        </div>
        {#if w.curated?.best}
          {@const b = w.curated.best}
          <div class="cur" class:local={b.local} title="Cheapest delivered from a curated seller">
            <span class="dot"></span>
            <b>{money(b.landed, b.currency)}</b>
            {#if !b.exact}<em>other pressing</em>{/if}
            <span class="sn">{b.seller_name || b.seller}</span>
            {#if w.curated.sellers > 1}<span class="muted more">+{w.curated.sellers - 1}</span>{/if}
          </div>
        {/if}
      </div>
    </button>
  {/snippet}

  {#if loaded && !wants.length}
    <Empty title="Your want list is empty">
      <p>Want-list records come from Discogs. If your first sync is still running, they'll appear here within a minute or two.</p>
      <p>
        Otherwise, add records to your <a href="https://www.discogs.com/mywantlist" target="_blank" rel="noreferrer">Discogs want list</a>
        and press Sync. The app then tracks their lowest prices and finds them at your curated sellers.
      </p>
    </Empty>
  {:else if view === 'albums'}
    {#if under.length}
      <h3 class="hot">At or under your ceiling <span>{under.length}</span></h3>
      <div class="grid">{#each under as w (w.release_id)}{@render card(w)}{/each}</div>
    {/if}
    {#each groups as g (g.id)}
      {#if g.rows.length}
        <h3>{g.label} <span>{g.rows.length}</span></h3>
        <div class="grid">{#each g.rows as w (w.release_id)}{@render card(w)}{/each}</div>
      {/if}
    {/each}
  {:else}
    {#if !shownBaskets.length}
      <p class="muted">No curated seller has anything from the want list yet. The seller refresh runs daily (Sellers tab).</p>
    {/if}
    <div class="grid baskets">
      {#each shownBaskets as b (b.seller)}
        <article class="basket">
          <div class="bh">
            <div>
              <div class="bn">{b.seller_name || b.seller}</div>
              <div class="muted small">{SELLER_TIER[b.tier] ?? b.tier}{#if b.local} · <span class="localtxt">Local</span>{/if}{#if b.rating_pct != null} · {b.rating_pct}%{/if}</div>
            </div>
            <div class="bt">
              <div class="readout">{money(b.basket.total)}</div>
              <div class="muted small">{b.picks.length} record{b.picks.length === 1 ? '' : 's'} delivered</div>
            </div>
          </div>
          <div class="bship small">
            {#if b.basket.free}<span class="good">Free shipping</span>
            {:else}Shipping {money(b.basket.shipping)}{#if b.basket.estimate} (est.){/if}{/if}
            {#if b.basket.toFree != null} · {money(b.basket.toFree)} more for free shipping{/if}
            {#if b.picks.length > 1 && b.separately - b.basket.total >= 1}
              · <span class="good">saves {money(b.separately - b.basket.total)}</span> vs separately
            {/if}
          </div>
          <ul>
            {#each b.picks as p (`${p.want_release_id}-${p.listing_id}`)}
              {@const w = byId.get(p.want_release_id)}
              <li>
                <button class="pick" onclick={() => (openId = p.want_release_id)}>
                  <span class="pt">{w ? `${w.artist} – ${w.title}` : p.description}</span>
                  <span class="pm muted">{cond(p.condition)}{#if !p.exact} · <em>other pressing</em>{/if}</span>
                </button>
                <a class="pp" href={p.uri ?? '#'} target="_blank" rel="noreferrer">{money(p.price, p.currency)} ↗</a>
              </li>
            {/each}
          </ul>
        </article>
      {/each}
    </div>
  {/if}
</section>

{#if open}
  <div class="scrim" onclick={() => (openId = null)} role="presentation"></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label={`${open.artist} – ${open.title}`}>
    <button class="close" onclick={() => (openId = null)} aria-label="Close">✕</button>
    <div class="top">
      {#if open.cover}<img class="big" src={open.cover} alt="" />{/if}
      <div class="info">
        <div class="t2">{open.title}</div>
        <div class="a2">{open.artist}</div>
        <div class="m">{[open.label, open.catno, open.country, open.year].filter(Boolean).join(' · ')}</div>
        {#if open.format_notes}<div class="m">{open.format_notes}</div>{/if}
        {#if open.notes}<div class="m note">“{open.notes}”</div>{/if}
        <div class="tiers">
          {#each TIERS as t}
            <button class:on={open.tier === t.id} onclick={() => save(open, { tier: open.tier === t.id ? null : t.id })}>{t.label}</button>
          {/each}
        </div>
      </div>
    </div>
    <div class="pricing">
      <div>
        <div class="plate-label">Lowest worldwide</div>
        <div class="lo">{money(open.lowest, open.currency)} <span class="tr">{trend(open)}</span></div>
        <div class="muted small">{open.num_for_sale ?? 0} for sale · {ago(open.checked_at)}</div>
      </div>
      <Sparkline points={open.history} ceiling={open.ceiling} width={180} height={44} />
      <label class="ceil">
        <span class="plate-label">Alert at or under</span>
        <input
          inputmode="decimal"
          placeholder="none"
          value={open.ceiling ?? ''}
          onchange={(e) => ceilingInput(open, e.currentTarget.value)}
          onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <span class="muted small">{status?.currency ?? ''}</span>
      </label>
      {#if open.ceiling_mismatch}
        <p class="warn small">
          This ceiling was set in {open.ceiling_currency}, but prices are now in {open.currency}, so it won't alert. Enter it
          again in {open.currency}.
        </p>
      {/if}
    </div>
    <div class="links">
      <a class="pill" href={open.listing} target="_blank" rel="noreferrer">Listings on Discogs ↗</a>
      <a class="pill ghost" href={`https://www.discogs.com/release/${open.release_id}`} target="_blank" rel="noreferrer">Release page ↗</a>
    </div>

    <h4>At curated sellers</h4>
    {#if !offers}
      <p class="muted small">Loading…</p>
    {:else if !offers.exact.length && !offers.other.length}
      <p class="muted small">None of your curated sellers has this right now.</p>
    {:else}
      {#each [{ label: 'This pressing', rows: offers.exact }, { label: 'Other pressings', rows: offers.other }] as sec}
        {#if sec.rows.length}
          <div class="plate-label sec">{sec.label}</div>
          {#each sec.rows as o (o.listing_id)}
            <a class="offer" href={o.uri ?? '#'} target="_blank" rel="noreferrer">
              <div class="os">
                <b>{o.seller_name || o.seller}</b>
                <span class="muted small">{SELLER_TIER[o.tier] ?? o.tier}{#if o.local} · <span class="localtxt">Local</span>{/if}{#if o.rating_pct != null} · {o.rating_pct}%{/if}</span>
              </div>
              <div class="od small">
                <span>{cond(o.condition)}{#if o.sleeve_condition} / {cond(o.sleeve_condition)}{/if}{#if o.copies > 1} · {o.copies} copies{/if}</span>
                {#if !o.exact}<span class="muted">{o.description}</span>{/if}
                {#if o.comments}<span class="muted cm">{o.comments}</span>{/if}
              </div>
              <div class="op">
                <div class="readout">{money(o.landed, o.currency)}</div>
                <div class="muted small">{money(o.price, o.currency)} + {o.free_shipping ? 'free' : money(o.shipping, o.currency)}{#if o.shipping_estimate} est.{/if}</div>
              </div>
            </a>
          {/each}
        {/if}
      {/each}
    {/if}
  </div>
{/if}

<style>
  .wants { padding: 8px 20px 40px; }
  .bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 13px; }
  .bar input {
    flex: 1; min-width: 200px; max-width: 380px; min-height: 44px; padding: 0 16px; border-radius: 22px;
    border: 1px solid var(--line); background: var(--panel); color: var(--text);
  }
  .seg { display: flex; gap: 4px; padding: 3px; border-radius: 25px; background: var(--metal-lo); border: 1px solid var(--line); }
  .seg button {
    min-height: 40px; padding: 0 16px; border-radius: 20px; border: 1px solid var(--metal-hi);
    background: var(--panel-2); color: var(--text); font-size: 13px; font-weight: 600; cursor: pointer;
    box-shadow: inset 0 1px 0 var(--metal-hi), 0 1px 2px rgb(0 0 0 / 0.5);
  }
  .seg button:not(.on):hover { border-color: var(--amber); }
  .seg button.on { background: var(--amber); border-color: var(--amber); color: var(--bg); box-shadow: 0 0 8px var(--amber-glow); }
  .seg i { font-style: normal; opacity: 0.7; margin-left: 4px; font-family: var(--font-readout); font-size: 11px; }
  .pill {
    min-height: 44px; padding: 0 16px; border-radius: 22px; border: 1px solid var(--amber); background: transparent; color: var(--amber);
    display: inline-flex; align-items: center; text-decoration: none; font-size: 13px; white-space: nowrap;
  }
  .pill.ghost { border-color: var(--line); color: var(--muted); }
  .pill.alert { background: var(--green); border-color: var(--green); color: var(--bg); font-weight: 600; }
  .pill:disabled { opacity: 0.4; }
  .status { font-size: 12px; margin: 8px 0 4px; }
  .muted { color: var(--muted); }
  .small { font-size: 12px; }
  .warn { color: var(--red); }
  .live, .good { color: var(--green); }
  .localtxt { color: var(--green); }
  h3 { font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); margin: 18px 0 8px; font-weight: 600; }
  h3 span { opacity: 0.6; margin-left: 6px; }
  h3.hot { color: var(--green); }

  /* Album cards: 3 across on a landscape iPad, 2 in portrait, 1 on a phone. */
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 8px; }
  .card {
    display: flex; gap: 12px; align-items: flex-start; text-align: left; padding: 10px; min-width: 0;
    background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); color: inherit;
  }
  .card:active { background: var(--panel-2); }
  .card.under { background: #13200f; border-color: #2f4a26; }
  .card.alert .lo::after { content: ' ●'; color: var(--green); font-size: 10px; vertical-align: middle; }
  .card img, .ph { width: 76px; height: 76px; border-radius: 3px; object-fit: cover; background: var(--panel-2); flex-shrink: 0; }
  .what { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
  .t { font-weight: 600; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .a, .m { color: var(--muted); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .m { font-size: 11.5px; }
  .nums { display: flex; gap: 8px; align-items: baseline; margin-top: 3px; font-size: 11.5px; font-variant-numeric: tabular-nums; }
  .lo { font-size: 15px; font-weight: 650; }
  .under .lo { color: var(--green); }
  .tr { font-size: 11px; color: var(--muted); margin-left: 2px; }
  .ceil-tag { color: var(--amber); }
  .cur { font-size: 11.5px; margin-top: 3px; display: flex; align-items: center; gap: 5px; min-width: 0; color: var(--text); white-space: nowrap; }
  .cur b { color: var(--amber); font-weight: 600; font-variant-numeric: tabular-nums; }
  .cur.local b { color: var(--green); }
  .cur em { color: var(--muted); font-style: normal; border: 1px solid var(--line); border-radius: 8px; padding: 0 5px; font-size: 10.5px; }
  .cur .sn { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .cur .more { flex-shrink: 0; }
  .dot { flex-shrink: 0; width: 6px; height: 6px; border-radius: 50%; background: var(--amber); }
  .cur.local .dot { background: var(--green); }

  /* By seller */
  .baskets { grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 12px; margin-top: 12px; }
  .basket { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 12px 14px; min-width: 0; }
  .bh { display: flex; justify-content: space-between; gap: 10px; }
  .bn { font-weight: 650; font-size: 15px; }
  .bt { text-align: right; }
  .bt .readout { font-size: 18px; }
  .bship { margin: 6px 0; color: var(--muted); }
  .basket ul { list-style: none; margin: 0; padding: 0; }
  .basket li { display: flex; align-items: center; gap: 8px; border-top: 1px solid var(--line); }
  .pick { flex: 1; min-width: 0; display: flex; flex-direction: column; text-align: left; background: none; border: 0; padding: 8px 0; min-height: 44px; }
  .pt { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pm { font-size: 11.5px; }
  .pm em { font-style: normal; }
  .pp { color: var(--amber); text-decoration: none; font-variant-numeric: tabular-nums; font-size: 13px; white-space: nowrap; min-height: 44px; display: flex; align-items: center; }

  /* Detail sheet */
  .scrim { position: fixed; inset: 0; background: rgb(0 0 0 / 0.55); z-index: 40; }
  .sheet {
    position: fixed; z-index: 41; top: 50%; left: 50%; transform: translate(-50%, -50%);
    width: min(720px, calc(100vw - 24px)); max-height: calc(100vh - 48px); overflow-y: auto; -webkit-overflow-scrolling: touch;
    background: var(--panel); border: 1px solid var(--metal-hi); border-radius: 14px; padding: 18px; box-shadow: 0 20px 60px rgb(0 0 0 / 0.6);
  }
  .close { position: absolute; top: 8px; right: 8px; width: 44px; height: 44px; border-radius: 22px; border: 0; background: var(--panel-2); color: var(--muted); }
  .top { display: flex; gap: 16px; padding-right: 40px; }
  .big { width: 140px; height: 140px; border-radius: 4px; object-fit: cover; flex-shrink: 0; }
  .info { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .t2 { font-size: 19px; font-weight: 650; }
  .a2 { color: var(--muted); font-size: 15px; }
  .note { white-space: normal; font-style: italic; }
  .tiers { display: flex; gap: 4px; margin-top: 8px; flex-wrap: wrap; }
  .tiers button {
    min-height: 36px; padding: 0 12px; border-radius: 18px; border: 1px solid var(--line); background: transparent; font-size: 12px; color: var(--muted);
  }
  .tiers button.on { border-color: var(--amber); color: var(--amber); }
  .pricing { display: flex; align-items: center; gap: 18px; flex-wrap: wrap; margin: 16px 0 10px; padding: 12px; background: var(--metal-lo); border-radius: 10px; }
  .pricing .lo { font-size: 20px; }
  .ceil { display: flex; flex-direction: column; gap: 4px; margin-left: auto; }
  .ceil input {
    min-height: 44px; width: 120px; padding: 0 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg);
    color: var(--text); font-variant-numeric: tabular-nums; text-align: right; font: inherit;
  }
  .links { display: flex; gap: 8px; flex-wrap: wrap; }
  h4 { margin: 18px 0 6px; font-size: 13px; }
  .sec { margin: 10px 0 4px; }
  .offer {
    display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1.4fr) auto; gap: 12px; align-items: center;
    padding: 10px; border-radius: 8px; color: inherit; text-decoration: none; border-top: 1px solid var(--line);
  }
  .offer:active { background: var(--panel-2); }
  .os, .od { display: flex; flex-direction: column; min-width: 0; }
  .od span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cm { font-style: italic; }
  .op { text-align: right; }
  .op .readout { font-size: 16px; }

  @media (max-width: 760px) {
    .wants { padding: 8px 12px 40px; }
    .grid, .baskets { grid-template-columns: 1fr; }
    .big { width: 96px; height: 96px; }
    .offer { grid-template-columns: minmax(0, 1fr) auto; }
    .od { grid-column: 1 / -1; grid-row: 2; }
    .ceil { margin-left: 0; }
  }
  .ceil-tag.stale { opacity: 0.6; text-decoration: line-through; }
</style>
