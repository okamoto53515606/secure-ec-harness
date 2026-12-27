import { errorName, log } from '../shared/log';
import { addDays, type Deps } from './deps';
import { afterChange, markPaid, refundIfDue, releasePending, syncPayment } from './orders';

const PENDING_TIMEOUT_MS = 40 * 60_000;
export const RETENTION_DAYS = 30;
const AUDIT_DAYS = 365;
// DSQL limits a transaction to 3,000 modified rows.
const DELETE_BATCH = 50;

/** Settles orders whose Stripe event never arrived. */
async function reconcilePending(deps: Deps): Promise<number> {
  const stale = await deps.db.query<{ id: string; stripe_session_id: string | null }>(
    `SELECT id, stripe_session_id FROM ec.orders
      WHERE status = 'pending_payment' AND created_at < $1 LIMIT 50`,
    [new Date(deps.now().getTime() - PENDING_TIMEOUT_MS)],
  );
  let settled = 0;
  for (const order of stale) {
    try {
      const session = order.stripe_session_id ? await deps.payments.getSession(order.stripe_session_id) : undefined;
      if (session?.status === 'complete') {
        if (!session.paid) continue;
        const result = await markPaid(deps, {
          orderId: order.id,
          sessionId: session.id,
          paymentIntentId: session.paymentIntentId,
        });
        if (result === 'paid') await afterChange(deps, order.id);
      } else {
        // Expire first so that the customer cannot pay after the stock is released.
        if (session?.status === 'open') await deps.payments.expireSession(session.id);
        await releasePending(deps, order.id);
      }
      settled++;
    } catch (error) {
      log('reconcile_failed', { orderId: order.id, error: errorName(error) });
    }
  }
  return settled;
}

async function retryRefunds(deps: Deps): Promise<number> {
  const due = await deps.db.query<{ id: string }>(
    `SELECT id FROM ec.orders WHERE status IN ('cancelled','returned') AND refunded_at IS NULL LIMIT 50`,
  );
  let refunded = 0;
  for (const { id } of due) {
    if (await refundIfDue(deps, id)) {
      await syncPayment(deps, id);
      refunded++;
    }
  }
  return refunded;
}

/** Physically deletes orders 30 days after they were closed. Unrefunded orders are kept. */
async function purgeOrders(deps: Deps): Promise<number> {
  let purged = 0;
  for (let round = 0; round < 20; round++) {
    const ids = (
      await deps.db.query<{ id: string }>(
        `SELECT id FROM ec.orders
          WHERE closed_at < $1 AND (status NOT IN ('cancelled','returned') OR refunded_at IS NOT NULL)
          LIMIT ${DELETE_BATCH}`,
        [addDays(deps.now(), -RETENTION_DAYS)],
      )
    ).map((row) => row.id);
    if (!ids.length) break;
    const list = ids.map((_, i) => `$${i + 1}`).join(',');
    await deps.db.tx(async (q) => {
      for (const table of ['action_tokens', 'mail_outbox', 'order_items']) {
        await q.query(`DELETE FROM ec.${table} WHERE order_id IN (${list})`, ids);
      }
      await q.query(`DELETE FROM ec.orders WHERE id IN (${list})`, ids);
    });
    purged += ids.length;
  }
  return purged;
}

export async function runCleanup(deps: Deps) {
  const settled = await reconcilePending(deps);
  const refunded = await retryRefunds(deps);
  const purged = await purgeOrders(deps);
  await deps.db.query(
    `DELETE FROM ec.audit_log WHERE id IN (SELECT id FROM ec.audit_log WHERE at < $1 LIMIT 1000)`,
    [addDays(deps.now(), -AUDIT_DAYS)],
  );
  await deps.notifyMail();
  const result = { settled, refunded, purged };
  log('cleanup', result);
  return result;
}
