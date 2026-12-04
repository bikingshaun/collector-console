<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from './api';

  type S = {
    tokenSet: boolean;
    tokenLast4: string | null;
    tokenSource: 'env' | 'settings' | null;
    username: string | null;
    location: string | null;
    country: string | null;
    currency: string;
    ntfyTopic: string | null;
    syncIntervalHours: number;
    priceCheckIntervalHours: number;
    sellerSyncIntervalHours: number;
    sellerShipsFrom: 'anywhere' | 'my_country';
    locked: string[];
    currencies: string[];
  };

  let { onChanged }: { onChanged: () => void } = $props();

  let s = $state<S | null>(null);
  let form = $state({
    currency: 'USD',
    country: '',
    sellerShipsFrom: 'anywhere',
    ntfyTopic: '',
    syncIntervalHours: 6,
    priceCheckIntervalHours: 6,
    sellerSyncIntervalHours: 24,
  });
  let saving = $state(false);
  let message = $state('');
  let error = $state('');

  let replacing = $state(false);
  let newToken = $state('');
  let connecting = $state(false);
  let tokenError = $state('');

  const isLocked = (k: string) => !!s?.locked.includes(k);

  function fill(x: S) {
    s = x;
    form = {
      currency: x.currency,
      country: x.country ?? '',
      sellerShipsFrom: x.sellerShipsFrom,
      ntfyTopic: x.ntfyTopic ?? '',
      syncIntervalHours: x.syncIntervalHours,
      priceCheckIntervalHours: x.priceCheckIntervalHours,
      sellerSyncIntervalHours: x.sellerSyncIntervalHours,
    };
  }

  onMount(async () => fill(await api<S>('/api/settings')));

  async function save(e: Event) {
    e.preventDefault();
    if (!s) return;
    saving = true;
    message = error = '';
    // Only send fields that aren't locked by the environment.
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(form)) if (!isLocked(k)) patch[k] = typeof v === 'string' ? v.trim() || null : Number(v);
    if (!isLocked('currency')) patch.currency = form.currency;
    patch.sellerShipsFrom = form.sellerShipsFrom;
    try {
      fill(await api<S>('/api/settings', { method: 'PUT', json: patch }));
      message = 'Saved.';
      onChanged();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
    }
  }

  async function replaceToken(e: Event) {
    e.preventDefault();
    connecting = true;
    tokenError = '';
    try {
      const r = await api<S & { changedAccount: boolean }>('/api/setup', { json: { token: newToken } });
      fill(r);
      newToken = '';
      replacing = false;
      message = r.changedAccount
        ? `Connected as ${r.username}. The previous account's records were cleared and a fresh sync has started.`
        : 'Token replaced. A sync has started.';
      onChanged();
    } catch (err) {
      tokenError = err instanceof Error ? err.message : String(err);
    } finally {
      connecting = false;
    }
  }
</script>

{#if s}
  <main class="settings">
    <section>
      <h2 class="plate-label">Discogs account</h2>
      <dl>
        <dt>Username</dt>
        <dd>
          {#if s.username}<a href={`https://www.discogs.com/user/${encodeURIComponent(s.username)}`} target="_blank" rel="noreferrer">{s.username} ↗</a>{:else}–{/if}
        </dd>
        <dt>Location</dt><dd>{s.location ?? '–'}</dd>
        <dt>Token</dt>
        <dd class="readout">
          {s.tokenSet ? `••••${s.tokenLast4 ?? ''}` : 'not set'}
          {#if s.tokenSource === 'env'}<span class="note">set in .env</span>{/if}
        </dd>
      </dl>
      {#if s.tokenSource !== 'env'}
        {#if replacing}
          <form class="row" onsubmit={replaceToken}>
            <input type="password" autocomplete="off" spellcheck="false" placeholder="Paste a new token" bind:value={newToken} />
            <button class="primary" disabled={connecting || newToken.trim().length < 20}>{connecting ? 'Checking…' : 'Use this token'}</button>
            <button type="button" onclick={() => ((replacing = false), (newToken = ''), (tokenError = ''))}>Cancel</button>
          </form>
          <p class="hint">A token for a different Discogs account replaces this one's records with the new account's.</p>
          {#if tokenError}<p class="warn">{tokenError}</p>{/if}
        {:else}
          <button onclick={() => (replacing = true)}>Replace token</button>
        {/if}
      {/if}
    </section>

    <form onsubmit={save}>
      <section>
        <h2 class="plate-label">Prices</h2>
        <label>
          <span>Currency</span>
          <select bind:value={form.currency} disabled={isLocked('currency')}>
            {#each s.currencies as c}<option value={c}>{c}</option>{/each}
          </select>
          {#if isLocked('currency')}<span class="note">set in .env</span>{/if}
        </label>
        <label>
          <span>Country you buy from</span>
          <input type="text" bind:value={form.country} placeholder="e.g. United States" maxlength="64" />
        </label>
        <label>
          <span>Curated sellers to match</span>
          <select bind:value={form.sellerShipsFrom}>
            <option value="anywhere">Any that ship to me</option>
            <option value="my_country">Only in {form.country || 'my country'}</option>
          </select>
        </label>
        <p class="hint">
          <b>Set Country to match the shipping address on your Discogs account.</b> Shipping quotes come from Discogs and are
          always for that address, so a different country here would mix up delivered prices.
        </p>
        <p class="hint">
          Your country is guessed from your Discogs location. "Any that ship to me" uses Discogs' shipping quote: a seller
          abroad with no quote doesn't ship to you. Prices from sellers in other currencies are converted at Discogs' rate.
          Changing currency or these options re-checks prices and seller stock.
        </p>
      </section>

      <section>
        <h2 class="plate-label">Price alerts (optional)</h2>
        <label>
          <span>ntfy topic</span>
          <input type="text" bind:value={form.ntfyTopic} placeholder="leave empty for no push alerts" disabled={isLocked('ntfyTopic')} />
          {#if isLocked('ntfyTopic')}<span class="note">set in .env</span>{/if}
        </label>
        <p class="hint">
          Alerts are pushed through <a href="https://ntfy.sh" target="_blank" rel="noreferrer">ntfy.sh</a>; subscribe to the same
          topic in the ntfy app. <b>Topics are public</b>: anyone who knows the name can read your alerts, so pick something hard to guess.
        </p>
      </section>

      <section>
        <h2 class="plate-label">Schedules (hours)</h2>
        <label>
          <span>Sync collection and want list every</span>
          <input type="number" min="1" max="720" bind:value={form.syncIntervalHours} disabled={isLocked('syncIntervalHours')} />
          {#if isLocked('syncIntervalHours')}<span class="note">set in .env</span>{/if}
        </label>
        <label>
          <span>Check want-list prices every</span>
          <input type="number" min="1" max="720" bind:value={form.priceCheckIntervalHours} disabled={isLocked('priceCheckIntervalHours')} />
          {#if isLocked('priceCheckIntervalHours')}<span class="note">set in .env</span>{/if}
        </label>
        <label>
          <span>Refresh curated sellers every</span>
          <input type="number" min="1" max="720" bind:value={form.sellerSyncIntervalHours} disabled={isLocked('sellerSyncIntervalHours')} />
          {#if isLocked('sellerSyncIntervalHours')}<span class="note">set in .env</span>{/if}
        </label>
      </section>

      <div class="actions">
        <button class="primary" disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
        {#if message}<span class="ok">{message}</span>{/if}
        {#if error}<span class="warn">{error}</span>{/if}
      </div>
    </form>

  </main>
{/if}

<style>
  .settings { max-width: 720px; margin: 0 auto; padding: 20px; display: grid; gap: 18px; }
  section { padding: 16px 18px; border-radius: 12px; background: var(--panel); box-shadow: inset 0 1px 0 var(--metal-hi); display: grid; gap: 12px; }
  h2 { margin: 0; }
  dl { display: grid; grid-template-columns: 110px 1fr; gap: 8px 12px; margin: 0; font-size: 14px; }
  dt { color: var(--muted); }
  dd { margin: 0; }
  a { color: var(--amber); }
  label { display: grid; grid-template-columns: 1fr minmax(140px, 240px) auto; align-items: center; gap: 12px; font-size: 14px; }
  input, select {
    min-height: 44px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--metal-lo); color: var(--text);
  }
  input:disabled, select:disabled { opacity: 0.5; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; }
  .row input { flex: 1 1 240px; font-family: var(--font-readout); }
  button {
    min-height: 44px; padding: 0 18px; border-radius: 22px; border: 1px solid var(--line); background: var(--panel-2); justify-self: start;
  }
  .primary { border: 0; background: linear-gradient(180deg, #f6b752, #d98f22); color: #1a1206; font-weight: 650; }
  button:disabled { opacity: 0.4; cursor: default; }
  .hint { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
  .note { color: var(--muted); font-size: 12px; font-family: var(--font-ui); text-shadow: none; margin-left: 8px; }
  .actions { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
  .ok { color: var(--green); font-size: 13px; }
  .warn { color: var(--red); font-size: 13px; }
  form { display: grid; gap: 18px; }
  @media (max-width: 560px) {
    label { grid-template-columns: 1fr; gap: 6px; }
  }
</style>
