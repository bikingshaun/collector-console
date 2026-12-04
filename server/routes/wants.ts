import type { FastifyInstance } from 'fastify';
import { isSyncing } from '../discogs/sync.js';
import { rerunnable } from '../rerun.js';
import { getSettings, isConnected, type Account } from '../settings.js';
import { curatedFor, isSweeping, listingUrl, pushAlert, shopWantsUrl, sweep, TIERS, type NewAlert } from '../prices.js';
import { offersByWant } from '../sellers/offers.js';

/** Want list with tiers, ceilings, price history and alerts. */
export function registerWants(
  app: FastifyInstance,
  acct: Account,
  log: (m: string) => void,
  notify: (msg: Record<string, unknown>) => void,
) {
  const { db } = acct;
  const onAlert = (a: NewAlert) => notify({ type: 'price_alert', alert: a });
  const runSweep = () =>
    sweep(acct, log, onAlert).then((r) => {
      notify({ type: 'library_changed' });
      return r;
    });

  const sweepAgain = rerunnable(runSweep, isSweeping, (e) => log(`[prices] sweep crashed: ${e}`));

  /* ---------- Schedule: same "due since last success" pattern as the Discogs sync ---------- */
  let checkPricesIfDue = () => {};
  {
    const tick = () => {
      // Wait for the Discogs sync, so a first sync isn't slowed down (both share one request queue).
      if (!isConnected(acct) || isSyncing() || isSweeping()) return;
      const intervalMs = getSettings(db).priceCheckIntervalHours * 3600_000;
      const last = db
        .prepare(`SELECT finished_at FROM sync_runs WHERE kind='prices' AND status='ok' ORDER BY id DESC LIMIT 1`)
        .pluck()
        .get() as string | undefined;
      if (!last || Date.now() - Date.parse(last) >= intervalMs) {
        log('[prices] check due');
        runSweep().catch((e) => log(`[prices] sweep crashed: ${e}`));
      }
    };
    setTimeout(tick, 60_000);
    setInterval(tick, 10 * 60_000);
    checkPricesIfDue = tick;
  }

  app.get('/api/wants', async () => {
    const rows = db
      .prepare(
        `SELECT w.release_id, w.date_added, w.rating, w.notes, r.title, r.artist, r.year, r.label, r.catno, r.country,
                r.format_notes, r.genres_json, r.styles_json, r.cover_file, r.cover_url, r.thumb_url,
                s.tier, s.ceiling, s.ceiling_currency,
                pc.lowest, pc.currency, pc.num_for_sale, pc.checked_at, pc.blocked
         FROM want_items w
         JOIN releases r USING (release_id)
         LEFT JOIN want_settings s USING (release_id)
         LEFT JOIN price_checks pc ON pc.id = (SELECT MAX(id) FROM price_checks WHERE release_id = w.release_id)
         ORDER BY w.date_added DESC`,
      )
      .all() as any[];

    // 90 days of history for every release in one query.
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString();
    const hist = new Map<number, { t: string; p: number | null; n: number }[]>();
    for (const h of db
      .prepare(`SELECT release_id, checked_at, lowest, num_for_sale FROM price_checks WHERE checked_at >= ? ORDER BY checked_at`)
      .all(since) as any[]) {
      if (!hist.has(h.release_id)) hist.set(h.release_id, []);
      hist.get(h.release_id)!.push({ t: h.checked_at, p: h.lowest, n: h.num_for_sale });
    }
    const offers = offersByWant(db);
    const unseen = new Set(
      db.prepare(`SELECT DISTINCT release_id FROM price_alerts WHERE seen_at IS NULL`).pluck().all() as number[],
    );

    return rows.map(({ genres_json, styles_json, cover_file, cover_url, thumb_url, ...r }) => ({
      ...r,
      genres: JSON.parse(genres_json),
      styles: JSON.parse(styles_json),
      cover: cover_file ? `/covers/${cover_file}` : (cover_url ?? thumb_url ?? null),
      // A ceiling counts only against prices in the currency it was set in.
      ceiling_mismatch: r.ceiling != null && r.ceiling_currency != null && r.currency != null && r.ceiling_currency !== r.currency,
      under: r.ceiling != null && r.lowest != null && r.lowest <= r.ceiling && (r.ceiling_currency ?? r.currency) === r.currency,
      alert: unseen.has(r.release_id),
      listing: listingUrl(db, r.release_id),
      history: hist.get(r.release_id) ?? [],
      curated: (() => {
        const o = offers.get(r.release_id);
        return o ? { best: o.best, exact: o.exact.length, other: o.other.length, sellers: new Set([...o.exact, ...o.other].map((x) => x.seller)).size } : null;
      })(),
    }));
  });

  app.put<{ Params: { id: string }; Body: { tier?: string | null; ceiling?: number | string | null } }>(
    '/api/wants/:id',
    async (req, reply) => {
      const id = Number(req.params.id);
      if (!db.prepare(`SELECT 1 FROM want_items WHERE release_id=?`).get(id)) return reply.code(404).send({ error: 'Not on the want list' });
      const cur = (db.prepare(`SELECT tier, ceiling, ceiling_currency FROM want_settings WHERE release_id=?`).get(id) as any) ?? {
        tier: null,
        ceiling: null,
        ceiling_currency: null,
      };
      let { tier, ceiling } = cur;
      let ceilingCurrency: string | null = cur.ceiling_currency;
      if ('tier' in req.body) {
        if (req.body.tier !== null && !TIERS.includes(req.body.tier as any)) return reply.code(400).send({ error: 'Unknown tier' });
        tier = req.body.tier;
      }
      if ('ceiling' in req.body) {
        const c = req.body.ceiling;
        if (c === null || c === '') ceiling = null;
        else {
          const n = Math.round(Number(c) * 100) / 100;
          if (!Number.isFinite(n) || n <= 0) return reply.code(400).send({ error: 'Ceiling must be a positive amount' });
          ceiling = n;
          ceilingCurrency = getSettings(db).currency; // a ceiling is in the currency it was typed in
        }
      }
      db.prepare(
        `INSERT INTO want_settings (release_id, tier, ceiling, ceiling_currency, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(release_id) DO UPDATE SET tier=excluded.tier, ceiling=excluded.ceiling,
           ceiling_currency=excluded.ceiling_currency, updated_at=excluded.updated_at`,
      ).run(id, tier, ceiling, ceiling === null ? null : ceilingCurrency, new Date().toISOString());
      return { ok: true, tier, ceiling };
    },
  );

  app.post('/api/prices/check', async (_req, reply) => {
    if (!isConnected(acct)) return reply.code(400).send({ error: 'Connect your Discogs account first' });
    const already = isSweeping();
    runSweep().catch((e) => log(`[prices] sweep crashed: ${e}`));
    return reply.code(202).send({ started: !already, alreadyRunning: already });
  });

  app.get('/api/alerts', async () =>
    db
      .prepare(
        `SELECT a.*, r.artist, r.title FROM price_alerts a JOIN releases r USING (release_id) ORDER BY a.id DESC LIMIT 50`,
      )
      .all(),
  );

  app.post<{ Body: { release_id?: number } }>('/api/alerts/seen', async (req) => {
    const now = new Date().toISOString();
    if (req.body?.release_id) db.prepare(`UPDATE price_alerts SET seen_at=? WHERE release_id=? AND seen_at IS NULL`).run(now, req.body.release_id);
    else db.prepare(`UPDATE price_alerts SET seen_at=? WHERE seen_at IS NULL`).run(now);
    notify({ type: 'library_changed' });
    return { ok: true };
  });

  /** Retry pushes that failed (e.g. no network at the time). */
  app.post('/api/alerts/retry-push', async () => {
    const failed = db
      .prepare(
        `SELECT a.id, a.release_id, a.price, a.ceiling, a.currency, a.num_for_sale, r.artist, r.title
         FROM price_alerts a JOIN releases r USING (release_id) WHERE a.pushed_at IS NULL`,
      )
      .all() as NewAlert[];
    for (const a of failed) await pushAlert(db, { ...a, curated: curatedFor(db, a.release_id) });
    return { retried: failed.length };
  });

  app.get('/api/prices/status', async () => ({
    sweeping: isSweeping(),
    ntfyConfigured: !!getSettings(db).ntfyTopic,
    currency: getSettings(db).currency,
    shopUrl: shopWantsUrl(db),
    intervalHours: getSettings(db).priceCheckIntervalHours,
    last: db.prepare(`SELECT * FROM sync_runs WHERE kind='prices' ORDER BY id DESC LIMIT 1`).get() ?? null,
    unseenAlerts: db.prepare(`SELECT COUNT(*) FROM price_alerts WHERE seen_at IS NULL`).pluck().get(),
  }));

  return {
    /** Run now if due (called when a Discogs sync finishes). */
    checkPricesIfDue: () => checkPricesIfDue(),
    /** Run now regardless (after a currency change); if one is running, run again after it. */
    checkPricesNow: () => {
      if (isConnected(acct)) sweepAgain();
    },
  };
}
