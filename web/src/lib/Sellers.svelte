<script lang="ts">
  import { api, ago } from './api';
  import Empty from './Empty.svelte';
  import { live } from './live.svelte';

  type Shipping = {
    model?: string | null;
    us_flat_usd?: number | null;
    us_first_item_usd?: number | null;
    additional_item_usd?: number | null;
    us_range_usd?: [number, number] | null;
    free_over_usd?: number | null;
    additional_items?: string;
  };
  type Seller = {
    username: string;
    display_name: string | null;
    tier: 'go_to' | 'local' | 'specialist' | 'excluded';
    rank: number | null;
    role: string | null;
    specialty: string | null;
    location: string | null;
    discogs_location: string | null;
    local: boolean;
    stock_profile: string | null;
    shipping: Shipping;
    genres: Record<string, number> | null;
    styles: Record<string, number> | null;
    best_for: string[];
    caveats: string[];
    notes: string | null;
    excluded_reason: string | null;
    seed_vinyl_listed: number | null;
    seed_date: string | null;
    rating_pct: number | null;
    rating_count: number | null;
    num_for_sale: number | null;
    synced_at: string | null;
    sync_error: string | null;
    inventory_mode: string | null;
    inventory_synced_at: string | null;
    inventory_error: string | null;
    storefront: string;
    want_matches: number;
    exact_matches: number;
  };
  type Status = {
    running: boolean;
    progress: { seller: string; index: number; total: number } | null;
    intervalHours: number;
    currency: string;
    last: { finished_at: string | null; status: string; error: string | null } | null;
  };

  const TIERS = [
    { id: 'go_to', label: 'Go-to' },
    { id: 'local', label: 'Local' },
    { id: 'specialist', label: 'Specialist' },
    { id: 'excluded', label: 'Excluded' },
  ] as const;
  const MODELS = [
    { id: 'flat_unlimited', label: 'Flat rate, any number of records' },
    { id: 'per_order', label: 'Per order (first item + extra per item)' },
    { id: 'per_item', label: 'Per item' },
  ];

  let sellers = $state<Seller[]>([]);
  let loaded = $state(false);
  let status = $state<Status | null>(null);
  let error = $state('');
  let showExcluded = $state(false);
  let editing = $state<string | null>(null);
  let draft = $state<any>(null);
  type Offer = {
    listing_id: number;
    exact: boolean;
    description: string;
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
    copies: number;
  };
  type Stock = {
    items: { release_id: number; artist: string; title: string; year: number | null; cover: string | null; tier: string | null; offers: Offer[] }[];
    basket: {
      basket: { items: number; subtotal: number; shipping: number; total: number; estimate: boolean; free: boolean; toFree: number | null };
      separately: number;
    } | null;
  };
  let stockFor = $state<Seller | null>(null);
  let stock = $state<Stock | null>(null);
  async function openStock(s: Seller) {
    stockFor = s;
    stock = null;
    try {
      const r = await api<Stock>(`/api/sellers/${encodeURIComponent(s.username)}/stock`);
      if (stockFor?.username === s.username) stock = r;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const WANT_TIER: Record<string, string> = { essential: 'Essential', high: 'High Priority', when_ready: 'When Ready' };
  const cond = (c: string | null) => (c ? (c.match(/\(([^)]+)\)/)?.[1] ?? c) : '');

  let addName = $state('');
  let addTier = $state<Seller['tier']>('specialist');
  let adding = $state(false);

  async function load() {
    try {
      [sellers, status] = await Promise.all([api<Seller[]>('/api/sellers'), api<Status>('/api/sellers/status')]);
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
    if (!status?.running) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  });

  const nf = new Intl.NumberFormat('en-US');
  /** Sellers' published shipping figures are in USD. */
  const usd = (v: number | null | undefined) =>
    v == null ? '' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v);
  /** Offers and baskets are in the user's currency. */
  const money = (v: number | null | undefined) =>
    v == null ? '' : new Intl.NumberFormat('en-US', { style: 'currency', currency: status?.currency ?? 'USD' }).format(v);

  function shippingText(s: Shipping): string {
    const parts: string[] = [];
    if (s.model === 'flat_unlimited') parts.push(`${usd(s.us_flat_usd) || 'Flat'} flat, unlimited records`);
    else if (s.model === 'per_order')
      parts.push(`${usd(s.us_first_item_usd) || '?'} first item${s.additional_item_usd != null ? `, +${usd(s.additional_item_usd)} each extra` : s.additional_items ? `, ${s.additional_items}` : ''}`);
    else if (s.model === 'per_item')
      parts.push(s.us_first_item_usd != null ? `${usd(s.us_first_item_usd)} per item` : s.us_range_usd ? `${usd(s.us_range_usd[0])}–${usd(s.us_range_usd[1])} per item` : 'Per item');
    else parts.push('Shipping model not set');
    if (s.free_over_usd != null) parts.push(`free over ${usd(s.free_over_usd)}`);
    return parts.join(' · ');
  }
  const topGenres = (g: Record<string, number> | null) =>
    g ? Object.entries(g).sort((a, b) => b[1] - a[1]).slice(0, 6) : [];

  const groups = $derived(
    TIERS.map((t) => ({ ...t, rows: sellers.filter((s) => s.tier === t.id) })).filter(
      (g) => g.rows.length && (g.id !== 'excluded' || showExcluded),
    ),
  );
  const excludedCount = $derived(sellers.filter((s) => s.tier === 'excluded').length);

  function edit(s: Seller) {
    editing = s.username;
    draft = {
      tier: s.tier,
      rank: s.rank ?? '',
      local: s.local,
      display_name: s.display_name ?? '',
      location: s.location ?? '',
      specialty: s.specialty ?? '',
      notes: s.notes ?? '',
      excluded_reason: s.excluded_reason ?? '',
      best_for: s.best_for.join('\n'),
      caveats: s.caveats.join('\n'),
      model: s.shipping.model ?? '',
      us_flat_usd: s.shipping.us_flat_usd ?? '',
      us_first_item_usd: s.shipping.us_first_item_usd ?? '',
      additional_item_usd: s.shipping.additional_item_usd ?? '',
      free_over_usd: s.shipping.free_over_usd ?? '',
    };
  }
  async function save(s: Seller) {
    const d = draft;
    const n = (v: unknown) => (v === '' || v == null ? null : Number(v));
    try {
      await api(`/api/sellers/${encodeURIComponent(s.username)}`, {
        method: 'PUT',
        json: {
          tier: d.tier,
          rank: n(d.rank),
          local: d.local,
          display_name: d.display_name,
          location: d.location,
          specialty: d.specialty,
          notes: d.notes,
          excluded_reason: d.excluded_reason,
          best_for: d.best_for.split('\n'),
          caveats: d.caveats.split('\n'),
          shipping: {
            model: d.model || null,
            us_flat_usd: n(d.us_flat_usd),
            us_first_item_usd: n(d.us_first_item_usd),
            additional_item_usd: n(d.additional_item_usd),
            free_over_usd: n(d.free_over_usd),
          },
        },
      });
      editing = null;
      error = '';
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  async function remove(s: Seller) {
    if (!confirm(`Remove ${s.display_name || s.username} from the registry? Their matches go too.`)) return;
    try {
      await api(`/api/sellers/${encodeURIComponent(s.username)}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  async function refresh(username?: string) {
    try {
      await api('/api/sellers/refresh', { method: 'POST', json: username ? { username } : {} });
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  async function add(e: Event) {
    e.preventDefault();
    if (!addName.trim()) return;
    adding = true;
    try {
      await api('/api/sellers', { method: 'POST', json: { username: addName.trim(), tier: addTier } });
      addName = '';
      error = '';
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      adding = false;
    }
  }
</script>

<section class="sellers">
  <div class="bar">
    <form class="add" onsubmit={add}>
      <input placeholder="Add a Discogs seller…" bind:value={addName} autocapitalize="off" autocorrect="off" spellcheck="false" />
      <select bind:value={addTier} aria-label="Tier">
        {#each TIERS as t}<option value={t.id}>{t.label}</option>{/each}
      </select>
      <button class="pill" disabled={adding || !addName.trim()}>{adding ? 'Checking…' : 'Add'}</button>
    </form>
    <span class="muted">
      {#if status?.running}
        <span class="live">Refreshing {status.progress?.seller ?? ''} ({status.progress?.index}/{status.progress?.total})…</span>
      {:else}
        Refreshed {ago(status?.last?.finished_at)} · daily
        {#if status?.last?.status === 'error'}<b class="warn"> · {status.last.error ?? 'last refresh failed'}</b>{/if}
      {/if}
    </span>
    <button class="pill" onclick={() => refresh()} disabled={status?.running}>Refresh all</button>
  </div>
  {#if error}<p class="warn">{error}</p>{/if}

  {#if loaded && !sellers.length}
    <Empty title="No curated sellers">
      <p>Add a Discogs store you trust by its username in the box above (it's in the store's Discogs address, for example
        discogs.com/seller/<b>recordmule</b>). The app then checks their stock against your want list every day.</p>
    </Empty>
  {/if}
  {#each groups as g (g.id)}
    <h3>{g.label} <span>{g.rows.length}</span></h3>
    <div class="grid">
      {#each g.rows as s (s.username)}
        <article class="card" class:excluded={s.tier === 'excluded'}>
          {#if editing === s.username && draft}
            <div class="edit">
              <div class="head">
                <b>{s.display_name || s.username}</b>
                <span class="muted">@{s.username}</span>
              </div>
              <div class="two">
                <label>Tier
                  <select bind:value={draft.tier}>{#each TIERS as t}<option value={t.id}>{t.label}</option>{/each}</select>
                </label>
                <label>Rank <input inputmode="numeric" bind:value={draft.rank} placeholder="–" /></label>
              </div>
              <label class="check"><input type="checkbox" bind:checked={draft.local} /> Local (pickup possible, wins ties)</label>
              <label>Name <input bind:value={draft.display_name} /></label>
              <div class="two">
                <label>Location <input bind:value={draft.location} /></label>
                <label>Specialty <input bind:value={draft.specialty} /></label>
              </div>
              <fieldset>
                <legend>Shipping to you</legend>
                <select bind:value={draft.model}>
                  <option value="">Not set</option>
                  {#each MODELS as m}<option value={m.id}>{m.label}</option>{/each}
                </select>
                <div class="two">
                  {#if draft.model === 'flat_unlimited'}
                    <label>Flat $ <input inputmode="decimal" bind:value={draft.us_flat_usd} /></label>
                  {:else}
                    <label>First item $ <input inputmode="decimal" bind:value={draft.us_first_item_usd} /></label>
                  {/if}
                  {#if draft.model === 'per_order'}
                    <label>Each extra $ <input inputmode="decimal" bind:value={draft.additional_item_usd} /></label>
                  {/if}
                  <label>Free over $ <input inputmode="decimal" bind:value={draft.free_over_usd} placeholder="none" /></label>
                </div>
                <p class="hint">Discogs' own quote on each listing is used for one record; this decides how several combine.</p>
              </fieldset>
              <label>Best for (one per line)<textarea rows="3" bind:value={draft.best_for}></textarea></label>
              <label>Caveats (one per line)<textarea rows="2" bind:value={draft.caveats}></textarea></label>
              <label>Notes<textarea rows="2" bind:value={draft.notes}></textarea></label>
              {#if draft.tier === 'excluded'}
                <label>Why excluded<input bind:value={draft.excluded_reason} /></label>
              {/if}
              <div class="actions">
                <button class="pill solid" onclick={() => save(s)}>Save</button>
                <button class="pill" onclick={() => (editing = null)}>Cancel</button>
              </div>
            </div>
          {:else}
            <div class="head">
              <div class="names">
                <a class="name" href={s.storefront} target="_blank" rel="noreferrer">{s.display_name || s.username} ↗</a>
                <span class="muted">@{s.username}</span>
              </div>
              <div class="badges">
                {#if s.rank}<span class="badge">#{s.rank}</span>{/if}
                {#if s.role === 'runner_up'}<span class="badge">runner-up</span>{/if}
                {#if s.local}<span class="badge local">Local</span>{/if}
              </div>
            </div>
            {#if s.tier === 'excluded'}
              <p class="muted small">{s.excluded_reason || 'Excluded'}</p>
            {:else}
              <div class="loc muted">{s.location || s.discogs_location || ''}{#if s.specialty} · {s.specialty}{/if}</div>
              <div class="stats">
                <div><span class="readout">{s.rating_pct != null ? `${s.rating_pct}%` : '–'}</span><small>{s.rating_count != null ? `${nf.format(s.rating_count)} ratings` : 'rating'}</small></div>
                <div>
                  <span class="readout">{s.num_for_sale != null ? nf.format(s.num_for_sale) : '–'}</span>
                  <small>for sale{#if s.seed_vinyl_listed} · {nf.format(s.seed_vinyl_listed)} vinyl*{/if}</small>
                </div>
                {#if s.want_matches > 0}
                  <button class="hit stat-btn" onclick={() => openStock(s)} aria-label={`Show the ${s.want_matches} wanted records ${s.display_name || s.username} has`}>
                    <span class="readout">{s.want_matches} ›</span>
                    <small>wants · {s.exact_matches} exact</small>
                  </button>
                {:else}
                  <div>
                    <span class="readout">0</span>
                    <small>wants</small>
                  </div>
                {/if}
              </div>
              <div class="ship">{shippingText(s.shipping)}</div>
              {#if s.stock_profile}<div class="muted small">{s.stock_profile}</div>{/if}
              {#if s.genres}
                <div class="chips">
                  {#each topGenres(s.genres) as [g, n]}<span class="chip">{g} <i>{nf.format(n)}</i></span>{/each}
                </div>
              {/if}
              {#if s.styles}
                <div class="chips">
                  {#each Object.entries(s.styles) as [g, n]}<span class="chip amber">{g} <i>{nf.format(n)}</i></span>{/each}
                </div>
              {/if}
              {#if s.best_for.length}<ul class="good">{#each s.best_for as b}<li>{b}</li>{/each}</ul>{/if}
              {#if s.caveats.length}<ul class="bad">{#each s.caveats as c}<li>{c}</li>{/each}</ul>{/if}
              {#if s.notes}<p class="notes">{s.notes}</p>{/if}
              <div class="foot muted">
                {#if s.sync_error || s.inventory_error}
                  <b class="warn">{s.sync_error || s.inventory_error}</b>
                {:else}
                  Stock checked {ago(s.inventory_synced_at)}{#if s.inventory_mode} · {s.inventory_mode === 'full' ? 'whole inventory' : 'searched per want'}{/if}
                {/if}
              </div>
            {/if}
            <div class="actions">
              <button class="pill" onclick={() => edit(s)}>Edit</button>
              {#if s.tier !== 'excluded'}<button class="pill" onclick={() => refresh(s.username)} disabled={status?.running}>Refresh</button>{/if}
              <button class="pill ghost" onclick={() => remove(s)}>Remove</button>
            </div>
          {/if}
        </article>
      {/each}
    </div>
  {/each}

  {#if excludedCount}
    <button class="link" onclick={() => (showExcluded = !showExcluded)}>
      {showExcluded ? 'Hide' : 'Show'} {excludedCount} excluded seller{excludedCount === 1 ? '' : 's'}
    </button>
  {/if}
  {#if sellers.length}
    <p class="muted small">* Vinyl counts, genres and styles are from the {sellers.find((s) => s.seed_date)?.seed_date ?? 'seed'} snapshot; Discogs' API doesn't give them. Rating and number for sale (all formats) refresh daily.</p>
  {/if}
</section>

<svelte:window onkeydown={(e) => e.key === 'Escape' && (stockFor = null)} />

{#if stockFor}
  <div class="scrim" onclick={() => (stockFor = null)} role="presentation"></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label={`${stockFor.display_name || stockFor.username}: wanted records in stock`}>
    <button class="close" onclick={() => (stockFor = null)} aria-label="Close">✕</button>
    <div class="sh">
      <div>
        <div class="st">{stockFor.display_name || stockFor.username}</div>
        <div class="muted small">{stockFor.want_matches} from your want list · {stockFor.exact_matches} in the exact pressing</div>
      </div>
      {#if stock?.basket}
        {@const b = stock.basket}
        <div class="sb">
          <div class="readout">{money(b.basket.total)}</div>
          <div class="muted small">
            {b.basket.items} records in one order{#if b.basket.free} · free shipping{:else} · {money(b.basket.shipping)} shipping{#if b.basket.estimate} est.{/if}{/if}
          </div>
          {#if b.basket.toFree != null}<div class="muted small">{money(b.basket.toFree)} more for free shipping</div>{/if}
        </div>
      {/if}
    </div>
    <a class="pill" href={stockFor.storefront} target="_blank" rel="noreferrer">Storefront ↗</a>
    {#if !stock}
      <p class="muted small">Loading…</p>
    {:else}
      <ul class="stock">
        {#each stock.items as it (it.release_id)}
          <li>
            {#if it.cover}<img src={it.cover} alt="" loading="lazy" />{:else}<div class="ph"></div>{/if}
            <div class="sw">
              <div class="swt">{it.title}</div>
              <div class="muted small">{it.artist}{#if it.year} · {it.year}{/if}{#if it.tier} · <span class="tiertag">{WANT_TIER[it.tier]}</span>{/if}</div>
              {#each it.offers as o (o.listing_id)}
                <a class="copy" href={o.uri ?? '#'} target="_blank" rel="noreferrer">
                  <span class="cd">
                    {#if o.exact}<b class="ex">Exact</b>{:else}<em>Other pressing</em>{/if}
                    {cond(o.condition)}{#if o.sleeve_condition} / {cond(o.sleeve_condition)}{/if}{#if o.copies > 1} · {o.copies} copies{/if}
                    {#if !o.exact}<span class="muted desc">{o.description}</span>{/if}
                  </span>
                  <span class="cp">
                    <span class="readout">{money(o.landed)}</span>
                    <span class="muted tiny">{money(o.price)} + {o.free_shipping ? 'free' : money(o.shipping)}{#if o.shipping_estimate} est.{/if} ↗</span>
                  </span>
                </a>
              {/each}
            </div>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .sellers { padding: 8px 20px 40px; }
  .bar { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; margin-bottom: 12px; font-size: 13px; }
  .add { display: flex; gap: 8px; flex: 1; min-width: 280px; max-width: 520px; }
  .add input, select, .edit input, textarea {
    min-height: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--line); background: var(--panel);
    color: var(--text); font: inherit; font-size: 14px;
  }
  .add input { flex: 1; border-radius: 22px; padding: 0 16px; }
  textarea { padding: 10px 12px; resize: vertical; width: 100%; min-height: 0; }
  .pill { min-height: 44px; padding: 0 16px; border-radius: 22px; border: 1px solid var(--amber); background: transparent; color: var(--amber); font-size: 13px; }
  a.pill { display: inline-flex; align-items: center; text-decoration: none; }
  .pill.solid { background: var(--amber); color: var(--bg); font-weight: 600; }
  .pill.ghost { border-color: var(--line); color: var(--muted); }
  .pill:disabled { opacity: 0.4; }
  .muted { color: var(--muted); }
  .small { font-size: 12px; }
  .warn { color: var(--red); }
  .live { color: var(--green); }
  h3 { font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); margin: 22px 0 10px; font-weight: 600; }
  h3 span { opacity: 0.6; margin-left: 6px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 12px; }
  .card {
    background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px;
    display: flex; flex-direction: column; gap: 8px; min-width: 0;
  }
  .card.excluded { opacity: 0.7; }
  .head { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
  .names { min-width: 0; display: flex; flex-direction: column; }
  .name { color: var(--text); font-weight: 650; text-decoration: none; font-size: 15px; }
  .names .muted { font-size: 12px; }
  .badges { display: flex; gap: 4px; flex-shrink: 0; }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 10px; border: 1px solid var(--line); color: var(--muted); }
  .badge.local { border-color: var(--green); color: var(--green); }
  .loc { font-size: 12px; }
  .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; background: var(--metal-lo); border-radius: 8px; padding: 8px; }
  .stats div { display: flex; flex-direction: column; }
  .stats .readout { font-size: 16px; }
  .stats small { font-size: 10.5px; color: var(--muted); }
  .stat-btn {
    display: flex; flex-direction: column; align-items: flex-start; text-align: left; background: transparent; border: 0;
    padding: 0; margin: -4px; padding: 4px; border-radius: 6px; min-height: 44px; justify-content: center;
  }
  .stat-btn:active { background: var(--panel-2); }
  .stats .hit .readout { color: var(--green); text-shadow: 0 0 8px rgb(124 196 122 / 0.35); }
  .ship { font-size: 13px; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { font-size: 11px; padding: 2px 8px; border-radius: 10px; background: var(--panel-2); color: var(--muted); }
  .chip i { font-style: normal; opacity: 0.7; margin-left: 2px; }
  .chip.amber { color: var(--amber); }
  ul { margin: 0; padding-left: 18px; font-size: 12.5px; }
  ul.good li::marker { content: '+ '; color: var(--green); }
  ul.bad li::marker { content: '! '; color: var(--red); }
  ul.bad { color: var(--muted); }
  .notes { margin: 0; font-size: 12.5px; font-style: italic; }
  .foot { font-size: 11.5px; margin-top: auto; }
  .actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .actions .pill { min-height: 36px; padding: 0 12px; font-size: 12px; }
  .edit { display: flex; flex-direction: column; gap: 8px; }
  .edit label { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--muted); }
  .edit label.check { flex-direction: row; align-items: center; gap: 8px; font-size: 13px; color: var(--text); }
  .edit label.check input { min-height: 0; width: 20px; height: 20px; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  fieldset { border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; }
  legend { font-size: 11px; color: var(--muted); padding: 0 4px; }
  .hint { margin: 0; font-size: 11px; color: var(--muted); }
  .link { background: none; border: 0; color: var(--amber); padding: 12px 0; min-height: 44px; font-size: 13px; }
  .scrim { position: fixed; inset: 0; background: rgb(0 0 0 / 0.55); z-index: 40; }
  .sheet {
    position: fixed; z-index: 41; top: 50%; left: 50%; transform: translate(-50%, -50%);
    width: min(720px, calc(100vw - 24px)); max-height: calc(100vh - 48px); overflow-y: auto; -webkit-overflow-scrolling: touch;
    background: var(--panel); border: 1px solid var(--metal-hi); border-radius: 14px; padding: 18px; box-shadow: 0 20px 60px rgb(0 0 0 / 0.6);
    display: flex; flex-direction: column; gap: 10px; align-items: flex-start;
  }
  .close { position: absolute; top: 8px; right: 8px; width: 44px; height: 44px; border-radius: 22px; border: 0; background: var(--panel-2); color: var(--muted); }
  .sh { display: flex; justify-content: space-between; gap: 16px; width: 100%; padding-right: 48px; flex-wrap: wrap; }
  .st { font-size: 19px; font-weight: 650; }
  .sb { text-align: right; }
  .sb .readout { font-size: 20px; }
  .stock { list-style: none; margin: 0; padding: 0; width: 100%; }
  .stock li { display: flex; gap: 12px; padding: 12px 0; border-top: 1px solid var(--line); }
  .stock img, .stock .ph { width: 64px; height: 64px; border-radius: 3px; object-fit: cover; background: var(--panel-2); flex-shrink: 0; }
  .sw { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .swt { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tiertag { color: var(--amber); }
  .copy {
    display: flex; justify-content: space-between; align-items: center; gap: 10px; min-height: 44px; padding: 4px 8px; margin: 0 -8px;
    border-radius: 8px; color: inherit; text-decoration: none; font-size: 12.5px;
  }
  .copy:active { background: var(--panel-2); }
  .cd { min-width: 0; display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: baseline; }
  .cd .desc { flex-basis: 100%; font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ex { color: var(--green); font-weight: 600; font-size: 11px; }
  .cd em { font-style: normal; font-size: 11px; color: var(--muted); border: 1px solid var(--line); border-radius: 8px; padding: 0 5px; }
  .cp { display: flex; flex-direction: column; align-items: flex-end; flex-shrink: 0; }
  .cp .readout { font-size: 15px; }
  .tiny { font-size: 11px; }
  @media (max-width: 760px) {
    .sellers { padding: 8px 12px 40px; }
    .grid { grid-template-columns: 1fr; }
    /* Username on its own line, tier and Add below it. */
    .add { flex-wrap: wrap; min-width: 0; max-width: none; flex-basis: 100%; }
    .add input { flex: 1 1 100%; }
  }
</style>
