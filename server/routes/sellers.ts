import type { FastifyInstance } from 'fastify';
import { isSyncing } from '../discogs/sync.js';
import { rerunnable } from '../rerun.js';
import { getSettings, isConnected, type Account } from '../settings.js';
import { sellerSyncState, syncSellers } from '../sellers/inventory.js';
import { offersByWant, sellerBaskets, sellerStock } from '../sellers/offers.js';
import {
  addSeller,
  getSeller,
  importSeedIfEmpty,
  listSellers,
  removeSeller,
  updateSeller,
  type SellerPatch,
} from '../sellers/registry.js';

/** Curated sellers: registry, daily refresh, want-list offers and baskets. */
export function registerSellers(
  app: FastifyInstance,
  acct: Account,
  log: (m: string) => void,
  notify: (msg: Record<string, unknown>) => void,
) {
  const { db } = acct;
  importSeedIfEmpty(db, undefined, log);

  const run = (only?: string) =>
    syncSellers(acct, log, only).then((r) => {
      notify({ type: 'library_changed' });
      return r;
    });

  const refreshAgain = rerunnable(() => run(), () => sellerSyncState().running, (e) => log(`[sellers] refresh crashed: ${e}`));

  let refreshSellersIfDue = () => {};
  {
    const tick = () => {
      if (!isConnected(acct) || isSyncing() || sellerSyncState().running) return;
      const intervalMs = getSettings(db).sellerSyncIntervalHours * 3600_000;
      const last = db
        .prepare(`SELECT finished_at FROM sync_runs WHERE kind='sellers' AND status='ok' ORDER BY id DESC LIMIT 1`)
        .pluck()
        .get() as string | undefined;
      if (!last || Date.now() - Date.parse(last) >= intervalMs) {
        log('[sellers] refresh due');
        run().catch((e) => log(`[sellers] refresh crashed: ${e}`));
      }
    };
    // After the collection sync and the price check have had their turn at the queue.
    setTimeout(tick, 5 * 60_000);
    setInterval(tick, 15 * 60_000);
    refreshSellersIfDue = tick;
  }

  const fail = (reply: any, e: unknown, code = 400) => reply.code(code).send({ error: e instanceof Error ? e.message : String(e) });

  app.get('/api/sellers', async () => {
    const counts = new Map(
      (
        db
          .prepare(
            `SELECT sl.seller, COUNT(DISTINCT sl.want_release_id) AS wants,
                    COUNT(DISTINCT CASE WHEN sl.exact=1 THEN sl.want_release_id END) AS exact
             FROM seller_listings sl JOIN want_items w ON w.release_id = sl.want_release_id
             WHERE sl.currency = ? GROUP BY sl.seller COLLATE NOCASE`,
          )
          .all(getSettings(db).currency) as { seller: string; wants: number; exact: number }[]
      ).map((r) => [r.seller.toLowerCase(), r]),
    );
    return listSellers(db).map((s) => ({
      ...s,
      want_matches: counts.get(s.username.toLowerCase())?.wants ?? 0,
      exact_matches: counts.get(s.username.toLowerCase())?.exact ?? 0,
    }));
  });

  app.get('/api/sellers/status', async () => ({
    ...sellerSyncState(),
    intervalHours: getSettings(db).sellerSyncIntervalHours,
    currency: getSettings(db).currency,
    last: db.prepare(`SELECT * FROM sync_runs WHERE kind='sellers' ORDER BY id DESC LIMIT 1`).get() ?? null,
  }));

  app.post<{ Body: { username?: string; tier?: string } }>('/api/sellers', async (req, reply) => {
    if (!isConnected(acct)) return reply.code(400).send({ error: 'Connect your Discogs account first' });
    try {
      const s = await addSeller(acct, String(req.body?.username ?? ''), String(req.body?.tier ?? 'specialist'));
      notify({ type: 'library_changed' });
      return s;
    } catch (e) {
      return fail(reply, e);
    }
  });

  app.put<{ Params: { username: string }; Body: SellerPatch }>('/api/sellers/:username', async (req, reply) => {
    try {
      const s = updateSeller(db, req.params.username, req.body ?? {});
      notify({ type: 'library_changed' });
      return s;
    } catch (e) {
      return fail(reply, e, getSeller(db, req.params.username) ? 400 : 404);
    }
  });

  app.delete<{ Params: { username: string } }>('/api/sellers/:username', async (req, reply) => {
    if (!removeSeller(db, req.params.username)) return reply.code(404).send({ error: 'Not in the registry' });
    notify({ type: 'library_changed' });
    return { ok: true };
  });

  /** Start a refresh of every seller, or of one ({ username }). */
  app.post<{ Body: { username?: string } }>('/api/sellers/refresh', async (req, reply) => {
    if (!isConnected(acct)) return reply.code(400).send({ error: 'Connect your Discogs account first' });
    const already = sellerSyncState().running;
    run(req.body?.username || undefined).catch((e) => log(`[sellers] refresh crashed: ${e}`));
    return reply.code(202).send({ started: !already, alreadyRunning: already });
  });

  app.get('/api/sellers/baskets', async () => sellerBaskets(db));

  /** One seller's matching stock: each want they have, with every copy. */
  app.get<{ Params: { username: string } }>('/api/sellers/:username/stock', async (req, reply) => {
    if (!getSeller(db, req.params.username)) return reply.code(404).send({ error: 'Not in the registry' });
    return sellerStock(db, req.params.username);
  });

  app.get<{ Params: { id: string } }>('/api/wants/:id/offers', async (req) => {
    const w = offersByWant(db, Number(req.params.id)).get(Number(req.params.id));
    return w ?? { exact: [], other: [], best: null };
  });

  return {
    /** Run now if due (called when a Discogs sync finishes). */
    refreshSellersIfDue: () => refreshSellersIfDue(),
    /** Run now regardless (after a currency or country change); if one is running, run again after it. */
    refreshSellersNow: () => {
      if (isConnected(acct)) refreshAgain();
    },
  };
}
