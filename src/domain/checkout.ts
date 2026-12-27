import { randomUUID } from 'node:crypto';
import { isSellableCountry } from '../shared/countries';
import { newOrderNo } from '../shared/ids';
import { DomainError, errorName, log } from '../shared/log';
import { COUNTRY, CURRENCIES, LOCALES, SKU, UUID, int, object, oneOf, str } from '../shared/validate';
import type { Deps } from './deps';
import { releasePending } from './orders';

// Stripe requires at least 30 minutes; the margin covers clock skew.
const SESSION_MINUTES = 31;
const MAX_LINES = 20;

export function parseCheckout(body: unknown, maxQtyPerItem: number) {
  const input = object(body);
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > MAX_LINES) {
    throw new DomainError('invalid_request', 'invalid value: items');
  }
  const items = input.items
    .map((raw) => {
      const item = object(raw, 'items');
      return { sku: str(item.sku, 'sku', SKU), qty: int(item.qty, 'qty', 1, maxQtyPerItem) };
    })
    .sort((a, b) => a.sku.localeCompare(b.sku));
  if (new Set(items.map((i) => i.sku)).size !== items.length) {
    throw new DomainError('invalid_request', 'duplicate sku');
  }
  const country = str(input.country, 'country', COUNTRY);
  if (!isSellableCountry(country)) throw new DomainError('unavailable_country', 'country is not served', 422);
  return {
    items,
    country,
    currency: oneOf(input.currency, 'currency', CURRENCIES),
    locale: oneOf(input.locale, 'locale', LOCALES),
    requestId: str(input.requestId, 'requestId', UUID).toLowerCase(),
  };
}

export async function createCheckout(deps: Deps, body: unknown): Promise<{ checkoutUrl: string }> {
  const { db, config, payments } = deps;
  const input = parseCheckout(body, config.maxQtyPerItem);

  const [existing] = await db.query<{ status: string; stripe_session_id: string | null }>(
    `SELECT status, stripe_session_id FROM ec.orders WHERE request_id = $1`,
    [input.requestId],
  );
  if (existing) {
    if (existing.status === 'pending_payment' && existing.stripe_session_id) {
      const session = await payments.getSession(existing.stripe_session_id);
      if (session.status === 'open' && session.url) return { checkoutUrl: session.url };
    }
    throw new DomainError('duplicate_request', 'requestId was already used', 409);
  }

  const now = deps.now();
  const orderId = randomUUID();
  const orderNo = newOrderNo();

  const order = await db
    .tx(async (q) => {
      const [rate] = await q.query<{ amount: number }>(
        `SELECT amount FROM ec.shipping_rates WHERE country = $1 AND currency = $2`,
        [input.country, input.currency],
      );
      if (!rate) throw new DomainError('unavailable_country', 'country is not served', 422);

      const lines = [];
      for (const { sku, qty } of input.items) {
        const [product] = await q.query<{ name: string; price: number | null }>(
          `SELECT name_${input.locale} AS name, price_${input.currency} AS price
             FROM ec.products WHERE sku = $1 AND active`,
          [sku],
        );
        if (!product || product.price === null) {
          throw new DomainError('unknown_sku', 'product is not on sale', 422, { sku });
        }
        const reserved = await q.query(
          `UPDATE ec.inventory SET reserved = reserved + $2
            WHERE sku = $1 AND on_hand - reserved >= $2 RETURNING sku`,
          [sku, qty],
        );
        if (!reserved.length) throw new DomainError('out_of_stock', 'not enough stock', 409, { sku });
        lines.push({ sku, qty, name: product.name, unitPrice: product.price });
      }

      const total = lines.reduce((sum, l) => sum + l.qty * l.unitPrice, rate.amount);
      if (total > config.maxTotal[input.currency]) {
        throw new DomainError('amount_too_large', 'order exceeds the limit', 422);
      }
      await q.query(
        `INSERT INTO ec.orders (id, order_no, request_id, status, locale, currency, country,
           shipping_amount, total, created_at)
         VALUES ($1,$2,$3,'pending_payment',$4,$5,$6,$7,$8,$9)`,
        [orderId, orderNo, input.requestId, input.locale, input.currency, input.country, rate.amount, total, now],
      );
      for (const line of lines) {
        await q.query(`INSERT INTO ec.order_items (order_id, sku, qty, unit_price) VALUES ($1,$2,$3,$4)`, [
          orderId,
          line.sku,
          line.qty,
          line.unitPrice,
        ]);
      }
      return { lines, shippingAmount: rate.amount };
    })
    .catch((error) => {
      if ((error as { code?: string }).code === '23505') {
        throw new DomainError('duplicate_request', 'requestId was already used', 409);
      }
      throw error;
    });

  try {
    const site = await deps.siteUrl();
    const session = await payments.createSession({
      orderId,
      orderNo,
      app: config.app,
      locale: input.locale,
      currency: input.currency,
      country: input.country,
      shippingAmount: order.shippingAmount,
      items: order.lines,
      successUrl: `${site}/thanks.html?lang=${input.locale}&order=${orderNo}`,
      cancelUrl: `${site}/cart.html?lang=${input.locale}`,
      expiresAt: new Date(now.getTime() + SESSION_MINUTES * 60_000),
    });
    await db.query(`UPDATE ec.orders SET stripe_session_id = $2 WHERE id = $1 AND status = 'pending_payment'`, [
      orderId,
      session.id,
    ]);
    return { checkoutUrl: session.url };
  } catch (error) {
    log('checkout_session_failed', { orderNo, error: errorName(error) });
    await releasePending(deps, orderId);
    throw new DomainError('payment_unavailable', 'payment service is unavailable', 502);
  }
}
