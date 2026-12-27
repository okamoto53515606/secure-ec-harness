import { randomUUID } from 'node:crypto';
import type { Querier } from '../shared/db';
import { errorName, log } from '../shared/log';
import type { Currency, Locale } from '../shared/validate';
import { addDays, type Deps } from './deps';

export type Status =
  | 'pending_payment'
  | 'paid'
  | 'cancelled'
  | 'preparing'
  | 'shipped'
  | 'return_requested'
  | 'returned';

export type Actor = 'customer' | 'store' | 'system';
export type MailType = 'order_received' | 'cancelled' | 'shipped' | 'return_received' | 'return_rejected' | 'returned';

export interface Order {
  id: string;
  order_no: string;
  status: Status;
  locale: Locale;
  currency: Currency;
  country: string;
  shipping_amount: number;
  total: number;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  carrier: string | null;
  tracking_number: string | null;
  created_at: Date;
  paid_at: Date | null;
  shipped_at: Date | null;
  closed_at: Date | null;
  refunded_at: Date | null;
}

export interface Item {
  sku: string;
  qty: number;
  unit_price: number;
  name_ja: string | null;
  name_en: string | null;
}

export async function findOrder(
  q: Querier,
  column: 'id' | 'order_no' | 'stripe_payment_intent_id',
  value: string,
): Promise<Order | undefined> {
  const [order] = await q.query<Order>(`SELECT * FROM ec.orders WHERE ${column} = $1`, [value]);
  return order;
}

export function getItems(q: Querier, orderId: string): Promise<Item[]> {
  return q.query<Item>(
    `SELECT i.sku, i.qty, i.unit_price, p.name_ja, p.name_en
       FROM ec.order_items i LEFT JOIN ec.products p ON p.sku = i.sku
      WHERE i.order_id = $1 ORDER BY i.sku`,
    [orderId],
  );
}

/** Updates the order only while it is still in one of `from`; returns undefined otherwise. */
async function transition(
  q: Querier,
  orderId: string,
  from: Status[],
  to: Status,
  changes: Partial<Record<keyof Order | 'reason_code', unknown>> = {},
): Promise<Order | undefined> {
  const params: unknown[] = [orderId, to];
  const set = Object.entries(changes).map(([column, value]) => `, ${column} = $${params.push(value)}`);
  const allowed = from.map((status) => `$${params.push(status)}`);
  const [order] = await q.query<Order>(
    `UPDATE ec.orders SET status = $2${set.join('')}
      WHERE id = $1 AND status IN (${allowed.join(',')}) RETURNING *`,
    params,
  );
  return order;
}

export async function audit(q: Querier, at: Date, actor: Actor, action: string, orderNo: string | null) {
  await q.query(`INSERT INTO ec.audit_log (id, at, actor, action, order_no) VALUES ($1,$2,$3,$4,$5)`, [
    randomUUID(),
    at,
    actor,
    action,
    orderNo,
  ]);
}

export async function queueMail(q: Querier, at: Date, orderId: string, type: MailType) {
  await q.query(`INSERT INTO ec.mail_outbox (id, order_id, type, created_at) VALUES ($1,$2,$3,$4)`, [
    randomUUID(),
    orderId,
    type,
    at,
  ]);
}

/** Keeps the long-term, personal-data-free sales aggregate. `sign` is -1 for reversals. */
async function recordSales(q: Querier, order: Order, at: Date, sign: 1 | -1) {
  for (const item of await getItems(q, order.id)) {
    await q.query(
      `INSERT INTO ec.sales_daily (day, sku, country, currency, qty, amount) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (day, sku, country, currency)
       DO UPDATE SET qty = ec.sales_daily.qty + EXCLUDED.qty, amount = ec.sales_daily.amount + EXCLUDED.amount`,
      [
        at.toISOString().slice(0, 10),
        item.sku,
        order.country,
        order.currency,
        sign * item.qty,
        sign * item.qty * item.unit_price,
      ],
    );
  }
}

async function restock(q: Querier, orderId: string) {
  for (const item of await getItems(q, orderId)) {
    await q.query(`UPDATE ec.inventory SET on_hand = on_hand + $2 WHERE sku = $1`, [item.sku, item.qty]);
  }
}

export function markPaid(
  deps: Deps,
  input: { orderId: string; sessionId: string; paymentIntentId: string | null },
): Promise<'paid' | 'duplicate' | 'missing'> {
  const now = deps.now();
  return deps.db.tx(async (q) => {
    const current = await findOrder(q, 'id', input.orderId);
    if (!current) return 'missing';
    if (current.stripe_session_id && current.stripe_session_id !== input.sessionId) return 'duplicate';
    const order = await transition(q, input.orderId, ['pending_payment'], 'paid', {
      paid_at: now,
      stripe_session_id: input.sessionId,
      stripe_payment_intent_id: input.paymentIntentId,
    });
    if (!order) return 'duplicate';
    for (const item of await getItems(q, order.id)) {
      await q.query(`UPDATE ec.inventory SET on_hand = on_hand - $2, reserved = reserved - $2 WHERE sku = $1`, [
        item.sku,
        item.qty,
      ]);
    }
    await recordSales(q, order, now, 1);
    await queueMail(q, now, order.id, 'order_received');
    await audit(q, now, 'system', 'paid', order.order_no);
    return 'paid';
  });
}

/** Releases the stock reservation of an unpaid order and removes it. */
export function releasePending(deps: Deps, orderId: string): Promise<boolean> {
  return deps.db.tx(async (q) => {
    const order = await findOrder(q, 'id', orderId);
    if (order?.status !== 'pending_payment') return false;
    for (const item of await getItems(q, orderId)) {
      await q.query(`UPDATE ec.inventory SET reserved = reserved - $2 WHERE sku = $1`, [item.sku, item.qty]);
    }
    await q.query(`DELETE FROM ec.order_items WHERE order_id = $1`, [orderId]);
    await q.query(`DELETE FROM ec.orders WHERE id = $1 AND status = 'pending_payment'`, [orderId]);
    return true;
  });
}

export async function cancelOrder(
  q: Querier,
  orderId: string,
  options: { actor: Actor; from: Status[]; reason: string | null; now: Date },
): Promise<boolean> {
  const { actor, from, reason, now } = options;
  const order = await transition(q, orderId, from, 'cancelled', { closed_at: now, reason_code: reason });
  if (!order) return false;
  await restock(q, orderId);
  await recordSales(q, order, now, -1);
  await queueMail(q, now, orderId, 'cancelled');
  await audit(q, now, actor, 'cancelled', order.order_no);
  return true;
}

export async function requestReturn(q: Querier, orderId: string, reason: string, now: Date): Promise<boolean> {
  const order = await transition(q, orderId, ['shipped'], 'return_requested', {
    closed_at: null,
    reason_code: reason,
  });
  if (!order) return false;
  await queueMail(q, now, orderId, 'return_received');
  await audit(q, now, 'customer', 'return_requested', order.order_no);
  return true;
}

export async function confirmReturn(q: Querier, orderId: string, putBack: boolean, now: Date): Promise<boolean> {
  const order = await transition(q, orderId, ['return_requested'], 'returned', { closed_at: now });
  if (!order) return false;
  if (putBack) await restock(q, orderId);
  await recordSales(q, order, now, -1);
  await queueMail(q, now, orderId, 'returned');
  await audit(q, now, 'store', 'returned', order.order_no);
  return true;
}

export async function rejectReturn(q: Querier, orderId: string, returnDays: number, now: Date): Promise<boolean> {
  const current = await findOrder(q, 'id', orderId);
  if (!current?.shipped_at) return false;
  const deadline = addDays(current.shipped_at, returnDays);
  const order = await transition(q, orderId, ['return_requested'], 'shipped', {
    closed_at: deadline > now ? deadline : now,
  });
  if (!order) return false;
  await queueMail(q, now, orderId, 'return_rejected');
  await audit(q, now, 'store', 'return_rejected', order.order_no);
  return true;
}

export async function startPreparing(q: Querier, orderId: string, now: Date): Promise<boolean> {
  const order = await transition(q, orderId, ['paid'], 'preparing');
  if (!order) return false;
  await audit(q, now, 'store', 'preparing', order.order_no);
  return true;
}

export async function revertPreparing(q: Querier, orderId: string, now: Date): Promise<void> {
  const order = await transition(q, orderId, ['preparing'], 'paid');
  if (order) await audit(q, now, 'system', 'preparing_reverted', order.order_no);
}

export async function shipOrder(
  q: Querier,
  orderId: string,
  shipment: { carrier: string; trackingNumber: string; returnDays: number; now: Date },
): Promise<boolean> {
  const { carrier, trackingNumber, returnDays, now } = shipment;
  const order = await transition(q, orderId, ['preparing'], 'shipped', {
    shipped_at: now,
    closed_at: addDays(now, returnDays),
    carrier,
    tracking_number: trackingNumber,
  });
  if (!order) return false;
  await queueMail(q, now, orderId, 'shipped');
  await audit(q, now, 'store', 'shipped', order.order_no);
  return true;
}

/** Full refund for cancelled and returned orders. Safe to call repeatedly; the cleanup job retries. */
export async function refundIfDue(deps: Deps, orderId: string): Promise<boolean> {
  const order = await findOrder(deps.db, 'id', orderId);
  if (!order?.stripe_payment_intent_id || order.refunded_at) return false;
  if (order.status !== 'cancelled' && order.status !== 'returned') return false;
  try {
    await deps.payments.refund(order.stripe_payment_intent_id, `refund-${order.id}`);
  } catch (error) {
    log('refund_failed', { orderNo: order.order_no, error: errorName(error) });
    return false;
  }
  await deps.db.query(`UPDATE ec.orders SET refunded_at = $2 WHERE id = $1 AND refunded_at IS NULL`, [
    order.id,
    deps.now(),
  ]);
  return true;
}

/** Mirrors the order state to Stripe, which keeps it after our rows are deleted. */
export async function syncPayment(deps: Deps, orderId: string): Promise<void> {
  const order = await findOrder(deps.db, 'id', orderId);
  if (!order?.stripe_payment_intent_id) return;
  const iso = (date: Date | null) => date?.toISOString() ?? '';
  try {
    await deps.payments.setMetadata(order.stripe_payment_intent_id, {
      status: order.status,
      carrier: order.carrier ?? '',
      tracking_number: order.tracking_number ?? '',
      paid_at: iso(order.paid_at),
      shipped_at: iso(order.shipped_at),
      refunded_at: iso(order.refunded_at),
    });
  } catch (error) {
    log('stripe_sync_failed', { orderNo: order.order_no, error: errorName(error) });
  }
}

/** Side effects that follow a committed state change. */
export async function afterChange(deps: Deps, orderId: string): Promise<void> {
  await refundIfDue(deps, orderId);
  await syncPayment(deps, orderId);
  await deps.notifyMail().catch((error) => log('mail_notify_failed', { error: errorName(error) }));
}
