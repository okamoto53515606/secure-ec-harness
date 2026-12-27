import type { Db } from '../shared/db';
import { DomainError } from '../shared/log';
import { ORDER_NO, object, oneOf, str } from '../shared/validate';
import type { Deps } from './deps';
import { afterChange, cancelOrder, confirmReturn, findOrder, queueMail, rejectReturn, type Status } from './orders';

export const ROW_LIMIT = 200;

/** SQL from the AI. The read-only database role is the security boundary; the checks only improve errors. */
export async function readOnlyQuery(db: Db, params: unknown) {
  const sql = object(params, 'params').sql;
  if (typeof sql !== 'string' || sql.length > 4000 || !/^\s*(select|with)\b/i.test(sql)) {
    throw new DomainError('invalid_request', 'sql must be a single SELECT or WITH statement');
  }
  const inner = sql.trim().replace(/;$/, '');
  try {
    const rows = await db.query(`SELECT * FROM (\n${inner}\n) AS q LIMIT ${ROW_LIMIT}`);
    return { rows, truncated: rows.length === ROW_LIMIT };
  } catch (error) {
    // Database errors describe the query itself and hold no personal data.
    throw new DomainError('query_failed', (error as Error).message);
  }
}

const RULES = {
  cancel: ['paid', 'preparing'],
  confirmReturn: ['return_requested'],
  rejectReturn: ['return_requested'],
} satisfies Record<string, Status[]>;

export type OrderAction = keyof typeof RULES | 'resendMail';

export async function orderAction(deps: Deps, action: OrderAction, params: unknown, dryRun: boolean) {
  const p = object(params, 'params');
  const orderNo = str(p.orderNo, 'orderNo', ORDER_NO);
  const order = await findOrder(deps.db, 'order_no', orderNo);
  if (!order) throw new DomainError('not_found', 'unknown order', 404);
  const summary = { orderNo, status: order.status, total: order.total, currency: order.currency };

  if (action === 'resendMail') {
    const type = oneOf(p.type, 'type', ['order_received', 'shipped'] as const);
    if (order.status !== (type === 'shipped' ? 'shipped' : 'paid')) {
      throw new DomainError('not_actionable', `order is ${order.status}`, 409);
    }
    if (!dryRun) {
      await queueMail(deps.db, deps.now(), order.id, type);
      await deps.notifyMail();
    }
    return { ...summary, mail: type };
  }

  const from: Status[] = RULES[action];
  if (!from.includes(order.status)) throw new DomainError('not_actionable', `order is ${order.status}`, 409);
  if (dryRun) return { ...summary, wouldRefund: action !== 'rejectReturn' };

  const now = deps.now();
  const done = await deps.db.tx((q) => {
    if (action === 'cancel') return cancelOrder(q, order.id, { actor: 'store', from, reason: null, now });
    if (action === 'confirmReturn') return confirmReturn(q, order.id, p.restock === true, now);
    return rejectReturn(q, order.id, deps.config.returnDays, now);
  });
  if (!done) throw new DomainError('not_actionable', 'order status changed', 409);
  await afterChange(deps, order.id);
  const after = await findOrder(deps.db, 'order_no', orderNo);
  return { ...summary, status: after!.status, refunded: Boolean(after!.refunded_at) };
}
