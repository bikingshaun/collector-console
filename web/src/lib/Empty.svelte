<script lang="ts">
  import type { Snippet } from 'svelte';

  /** A friendly "nothing here yet" panel with a next step. */
  let { title, children }: { title: string; children: Snippet } = $props();
</script>

<section class="empty">
  <span class="disc" aria-hidden="true"></span>
  <h2>{title}</h2>
  <div class="body">{@render children()}</div>
</section>

<style>
  .empty {
    max-width: 520px; margin: 40px auto; padding: 28px 24px; text-align: center; border-radius: 14px;
    background: var(--panel); box-shadow: inset 0 1px 0 var(--metal-hi);
  }
  .disc {
    display: block; width: 56px; height: 56px; margin: 0 auto 14px; border-radius: 50%;
    background: radial-gradient(circle, var(--amber) 0 9px, #111 10px 100%);
    box-shadow: inset 0 0 0 6px #161410, 0 4px 14px rgb(0 0 0 / 0.5);
  }
  h2 { font-family: var(--font-display); font-size: 19px; margin: 0 0 8px; }
  .body { color: var(--muted); font-size: 14px; line-height: 1.55; }
  .body :global(a) { color: var(--amber); }
  .body :global(p) { margin: 0 0 8px; }
</style>
