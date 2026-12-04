<script lang="ts">
  import { api } from './api';

  let {
    tokenError = null,
    envLocked = false,
    onDone,
  }: { tokenError?: string | null; envLocked?: boolean; onDone: () => void } = $props();

  let token = $state('');
  let busy = $state(false);
  let error = $state('');

  async function connect(e: Event) {
    e.preventDefault();
    busy = true;
    error = '';
    try {
      await api('/api/setup', { json: { token } });
      token = '';
      onDone();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busy = false;
    }
  }
</script>

<main class="setup">
  <section class="card">
    <div class="plate-label">Setup</div>
    <h1>Connect your Discogs account</h1>
    <p class="lead">
      Collector Console reads your collection and want list from Discogs. It never buys, messages or changes anything on
      your account.
    </p>

    {#if tokenError}<p class="warn" role="alert">{tokenError}</p>{/if}

    {#if envLocked}
      <p>Your token comes from the <code>DISCOGS_TOKEN</code> setting in <code>.env</code>. Put a new one there and restart the app.</p>
    {:else}
      <ol>
        <li>
          Open <a href="https://www.discogs.com/settings/developers" target="_blank" rel="noreferrer">Discogs › Settings › Developers</a>
          and sign in if asked.
        </li>
        <li>Click <b>Generate new token</b>, then copy the token.</li>
        <li>Paste it below.</li>
      </ol>
      <form onsubmit={connect}>
        <label class="plate-label" for="token">Personal access token</label>
        <input
          id="token"
          type="password"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          placeholder="Paste your token"
          bind:value={token}
        />
        <button class="primary" disabled={busy || token.trim().length < 20}>{busy ? 'Checking with Discogs…' : 'Connect'}</button>
      </form>
      {#if error}<p class="warn" role="alert">{error}</p>{/if}
      <p class="fine">
        The token is saved only in this app's database on this computer and is only ever sent to Discogs. You can remove it
        any time at Discogs › Settings › Developers.
      </p>
    {/if}
  </section>
</main>

<style>
  .setup { display: grid; place-items: start center; padding: 48px 20px; }
  .card {
    width: min(560px, 100%); padding: 28px 28px 22px; border-radius: 16px;
    background: linear-gradient(180deg, #1b1913 0%, #121009 100%);
    box-shadow: inset 0 1px 0 var(--metal-hi), 0 10px 40px rgb(0 0 0 / 0.5);
  }
  h1 { font-family: var(--font-display); font-size: 24px; margin: 6px 0 10px; }
  .lead { color: var(--muted); line-height: 1.5; margin: 0 0 18px; }
  ol { padding-left: 20px; line-height: 1.7; margin: 0 0 20px; }
  a { color: var(--amber); }
  form { display: grid; gap: 10px; }
  input {
    min-height: 48px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--line); background: var(--metal-lo);
    color: var(--text); font-family: var(--font-readout); font-size: 15px;
  }
  .primary {
    min-height: 48px; border-radius: 24px; border: 0; font-weight: 650; font-size: 15px;
    background: linear-gradient(180deg, #f6b752, #d98f22); color: #1a1206;
  }
  .primary:disabled { opacity: 0.4; cursor: default; }
  .warn { color: var(--red); line-height: 1.45; }
  .fine { color: var(--muted); font-size: 12.5px; line-height: 1.5; margin: 16px 0 0; }
  code { font-family: var(--font-readout); color: var(--amber); }
</style>
