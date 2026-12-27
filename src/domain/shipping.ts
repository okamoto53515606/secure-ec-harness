import { randomBytes } from 'node:crypto';
import { DomainError, errorName, log } from '../shared/log';
import type { ShippingAddress } from '../shared/payments';
import { ORDER_NO, object, str } from '../shared/validate';
import type { Deps } from './deps';
import {
  afterChange,
  findOrder,
  getItems,
  revertPreparing,
  shipOrder,
  startPreparing,
  syncPayment,
  type Order,
} from './orders';

export interface FileStore {
  put(key: string, body: string): Promise<void>;
  get(key: string): Promise<string>;
  delete(key: string): Promise<void>;
}

const EXPORT_COLUMNS = ['order_no', 'name', 'phone', 'country', 'postal_code', 'state', 'city', 'line1', 'line2', 'items'];
const IMPORT_HEADER = 'order_no,carrier,tracking_number';
const MAX_EXPORT = 200;
const MAX_IMPORT = 1000;
const CARRIER = /^[\p{L}\p{N} ._-]{1,40}$/u;
const TRACKING = /^[A-Za-z0-9-]{4,40}$/;

/** Neutralises spreadsheet formulas in customer-entered values. Phone numbers keep their leading +. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^\+[0-9 ()-]+$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function csvRow(order: Order, shipping: ShippingAddress, items: string) {
  const s = shipping;
  return [order.order_no, s.name, s.phone, s.country, s.postalCode, s.state, s.city, s.line1, s.line2, items]
    .map(csvCell)
    .join(',');
}

function orderNos(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_EXPORT) {
    throw new DomainError('invalid_request', 'invalid value: orderNos');
  }
  return value.map((v) => str(v, 'orderNos', ORDER_NO));
}

/**
 * Writes the shipping CSV. The result carries the object key and order numbers only: addresses and
 * download URLs must never reach the AI. Passing `orderNos` re-exports orders that are being prepared.
 */
export async function exportShipments(deps: Deps, store: FileStore, params: unknown, dryRun: boolean) {
  const p = object(params ?? {}, 'params');
  let candidates: Order[];
  if (p.orderNos === undefined) {
    candidates = await deps.db.query<Order>(
      `SELECT * FROM ec.orders WHERE status = 'paid' ORDER BY paid_at LIMIT ${MAX_EXPORT}`,
    );
  } else {
    const wanted = orderNos(p.orderNos);
    const found = await Promise.resolve(
      deps.db.query<Order>(
        `SELECT * FROM ec.orders WHERE status IN ('paid','preparing')
          AND order_no IN (${wanted.map((_, i) => `$${i + 1}`).join(',')}) ORDER BY paid_at`,
        wanted,
      ),
    );
    candidates = found;
  }
  if (dryRun) return { count: candidates.length, orderNos: candidates.map((o) => o.order_no) };

  const rows: string[] = [];
  const exported: Order[] = [];
  const claimed: string[] = [];
  const skipped: { orderNo: string; reason: string }[] = [];
  for (const order of candidates) {
    try {
      // Read the address before claiming, so a Stripe failure leaves the order untouched.
      const session = await deps.payments.getSession(order.stripe_session_id!);
      if (!session.shipping) {
        skipped.push({ orderNo: order.order_no, reason: 'no_shipping_address' });
        continue;
      }
      if (order.status === 'paid') {
        if (!(await deps.db.tx((q) => startPreparing(q, order.id, deps.now())))) {
          skipped.push({ orderNo: order.order_no, reason: 'status_changed' });
          continue;
        }
        claimed.push(order.id);
      }
      const items = (await getItems(deps.db, order.id)).map((i) => `${i.sku} x ${i.qty}`).join(' / ');
      rows.push(csvRow(order, session.shipping, items));
      exported.push(order);
    } catch (error) {
      log('export_order_failed', { orderNo: order.order_no, error: errorName(error) });
      skipped.push({ orderNo: order.order_no, reason: 'lookup_failed' });
    }
  }
  if (!exported.length) return { key: null, count: 0, orderNos: [], skipped };

  const stamp = deps.now().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const key = `exports/${stamp}-${randomBytes(4).toString('hex')}.csv`;
  try {
    // BOM so that Excel reads Japanese correctly.
    await store.put(key, `\uFEFF${[EXPORT_COLUMNS.join(','), ...rows].join('\r\n')}\r\n`);
  } catch (error) {
    for (const id of claimed) await deps.db.tx((q) => revertPreparing(q, id, deps.now()));
    throw error;
  }
  for (const id of claimed) await syncPayment(deps, id);
  return { key, count: exported.length, orderNos: exported.map((o) => o.order_no), skipped };
}

export async function importResults(deps: Deps, store: FileStore, params: unknown, dryRun: boolean) {
  const key = str(object(params, 'params').key, 'key', /^imports\/[A-Za-z0-9._-]{1,100}\.csv$/);
  const body = await store.get(key);
  const lines = body.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines[0]?.trim() !== IMPORT_HEADER) {
    throw new DomainError('invalid_csv', `the first line must be "${IMPORT_HEADER}"`);
  }
  if (lines.length - 1 > MAX_IMPORT) throw new DomainError('invalid_csv', `more than ${MAX_IMPORT} rows`);

  const shipped: string[] = [];
  // Errors never echo cell values: a wrongly uploaded file may contain personal data.
  const errors: { row: number; code: string; orderNo?: string }[] = [];
  for (const [index, line] of lines.slice(1).entries()) {
    const row = index + 2;
    const cells = line.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
    const [orderNo = '', carrier = '', trackingNumber = ''] = cells;
    if (cells.length !== 3 || !ORDER_NO.test(orderNo) || !CARRIER.test(carrier) || !TRACKING.test(trackingNumber)) {
      errors.push({ row, code: 'invalid_row' });
      continue;
    }
    const order = await findOrder(deps.db, 'order_no', orderNo);
    if (order?.status !== 'preparing') {
      errors.push({ row, code: order ? `status_is_${order.status}` : 'not_found', orderNo });
      continue;
    }
    if (!dryRun) {
      const done = await deps.db.tx((q) =>
        shipOrder(q, order.id, { carrier, trackingNumber, returnDays: deps.config.returnDays, now: deps.now() }),
      );
      if (!done) {
        errors.push({ row, code: 'status_changed', orderNo });
        continue;
      }
      await afterChange(deps, order.id);
    }
    shipped.push(orderNo);
  }
  if (!dryRun && !errors.length) await store.delete(key);
  return { shipped, errors };
}
