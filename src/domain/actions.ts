import type { Querier } from '../shared/db';
import { hashToken } from '../shared/ids';
import { DomainError } from '../shared/log';
import { object, oneOf, str } from '../shared/validate';
import type { Deps } from './deps';
import { afterChange, cancelOrder, findOrder, getItems, requestReturn, type Order } from './orders';

export type ActionType = 'cancel' | 'return';

export const REASON_CODES = {
  cancel: ['changed_mind', 'ordered_by_mistake', 'other'],
  return: ['defective', 'not_as_described', 'changed_mind', 'other'],
} as const;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const REQUIRED_STATUS = { cancel: 'paid', return: 'shipped' } as const;

async function resolve(q: Querier, token: string, now: Date) {
  const [row] = await q.query<{ order_id: string; type: ActionType; expires_at: Date; used_at: Date | null }>(
    `SELECT order_id, type, expires_at, used_at FROM ec.action_tokens WHERE token_hash = $1`,
    [hashToken(token)],
  );
  const order: Order | undefined = row && (await findOrder(q, 'id', row.order_id));
  if (!row || !order) throw new DomainError('not_found', 'link is not valid', 404);
  const actionable = !row.used_at && row.expires_at > now && order.status === REQUIRED_STATUS[row.type];
  return { row, order, actionable };
}

export async function lookupAction(deps: Deps, body: unknown) {
  const token = str(object(body).token, 'token', TOKEN);
  const { row, order, actionable } = await resolve(deps.db, token, deps.now());
  const items = await getItems(deps.db, order.id);
  return {
    type: row.type,
    orderNo: order.order_no,
    status: order.status,
    expiresAt: row.expires_at.toISOString(),
    actionable,
    reasonCodes: REASON_CODES[row.type],
    items: items.map((i) => ({ sku: i.sku, qty: i.qty, name: (order.locale === 'ja' ? i.name_ja : i.name_en) ?? i.sku })),
  };
}

export async function executeAction(deps: Deps, body: unknown) {
  const input = object(body);
  const token = str(input.token, 'token', TOKEN);
  const now = deps.now();

  const result = await deps.db.tx(async (q) => {
    const { row, order, actionable } = await resolve(q, token, now);
    const reason = oneOf(input.reasonCode, 'reasonCode', REASON_CODES[row.type] as readonly string[]);
    const notActionable = new DomainError('not_actionable', 'this link can no longer be used', 409);
    if (!actionable) throw notActionable;
    await q.query(`UPDATE ec.action_tokens SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL`, [
      hashToken(token),
      now,
    ]);
    const done =
      row.type === 'cancel'
        ? await cancelOrder(q, order.id, { actor: 'customer', from: ['paid'], reason, now })
        : await requestReturn(q, order.id, reason, now);
    if (!done) throw notActionable;
    return { orderId: order.id, orderNo: order.order_no, status: row.type === 'cancel' ? 'cancelled' : 'return_requested' };
  });

  await afterChange(deps, result.orderId);
  return { orderNo: result.orderNo, status: result.status };
}
