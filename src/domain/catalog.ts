import type { Db } from '../shared/db';
import { isSellableCountry } from '../shared/countries';
import { DomainError } from '../shared/log';
import { COUNTRY, CURRENCIES, SKU, int, object, oneOf, str, text } from '../shared/validate';
import type { ShopConfig } from './deps';

const MAX_PRICE = 100_000_000;
const price = (value: unknown, field: string) =>
  value === undefined || value === null ? null : int(value, field, 1, MAX_PRICE);

export async function upsertProduct(db: Db, params: unknown, dryRun: boolean) {
  const p = object(params, 'params');
  const product = {
    sku: str(p.sku, 'sku', SKU),
    nameJa: text(p.nameJa, 'nameJa', 200),
    nameEn: text(p.nameEn, 'nameEn', 200),
    descriptionJa: text(p.descriptionJa ?? '', 'descriptionJa', 2000),
    descriptionEn: text(p.descriptionEn ?? '', 'descriptionEn', 2000),
    priceJpy: price(p.priceJpy, 'priceJpy'),
    priceUsd: price(p.priceUsd, 'priceUsd'),
    active: p.active !== false,
  };
  if (product.priceJpy === null && product.priceUsd === null) {
    throw new DomainError('invalid_request', 'priceJpy or priceUsd is required');
  }
  if (!dryRun) {
    await db.tx(async (q) => {
      await q.query(
        `INSERT INTO ec.products (sku, name_ja, name_en, description_ja, description_en, price_jpy, price_usd, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (sku) DO UPDATE SET name_ja = EXCLUDED.name_ja, name_en = EXCLUDED.name_en,
           description_ja = EXCLUDED.description_ja, description_en = EXCLUDED.description_en,
           price_jpy = EXCLUDED.price_jpy, price_usd = EXCLUDED.price_usd, active = EXCLUDED.active`,
        Object.values(product),
      );
      await q.query(`INSERT INTO ec.inventory (sku) VALUES ($1) ON CONFLICT (sku) DO NOTHING`, [product.sku]);
    });
  }
  return product;
}

/** `delta` adds to the stock, `onHand` sets it. Stock can never drop below what is reserved. */
export async function adjustStock(db: Db, params: unknown, dryRun: boolean) {
  const p = object(params, 'params');
  const sku = str(p.sku, 'sku', SKU);
  if ((p.delta === undefined) === (p.onHand === undefined)) {
    throw new DomainError('invalid_request', 'exactly one of delta or onHand is required');
  }
  return db.tx(async (q) => {
    const [current] = await q.query<{ on_hand: number; reserved: number }>(
      `SELECT on_hand, reserved FROM ec.inventory WHERE sku = $1`,
      [sku],
    );
    if (!current) throw new DomainError('not_found', 'unknown sku', 404);
    const onHand =
      p.onHand !== undefined
        ? int(p.onHand, 'onHand', 0, 1_000_000)
        : current.on_hand + int(p.delta, 'delta', -1_000_000, 1_000_000);
    if (onHand < current.reserved) {
      throw new DomainError('invalid_stock', `stock cannot be lower than the reserved quantity (${current.reserved})`, 409);
    }
    if (!dryRun) await q.query(`UPDATE ec.inventory SET on_hand = $2 WHERE sku = $1`, [sku, onHand]);
    return { sku, before: current.on_hand, onHand, reserved: current.reserved };
  });
}

export async function setShippingRate(db: Db, params: unknown, dryRun: boolean) {
  const p = object(params, 'params');
  const country = str(p.country, 'country', COUNTRY);
  const currency = oneOf(p.currency, 'currency', CURRENCIES);
  if (p.amount === null) {
    if (!dryRun) await db.query(`DELETE FROM ec.shipping_rates WHERE country = $1 AND currency = $2`, [country, currency]);
    return { country, currency, amount: null };
  }
  if (!isSellableCountry(country)) {
    throw new DomainError('unavailable_country', 'EU/EEA/UK and sanctioned countries are not supported in v1', 422);
  }
  const amount = int(p.amount, 'amount', 0, MAX_PRICE);
  if (!dryRun) {
    await db.query(
      `INSERT INTO ec.shipping_rates (country, currency, amount) VALUES ($1,$2,$3)
       ON CONFLICT (country, currency) DO UPDATE SET amount = EXCLUDED.amount`,
      [country, currency, amount],
    );
  }
  return { country, currency, amount };
}

/** Public data for the storefront. Stock is reduced to a boolean on purpose. */
export async function buildCatalog(db: Db, config: ShopConfig, now: Date) {
  const products = await db.query<{
    sku: string;
    name_ja: string;
    name_en: string;
    description_ja: string;
    description_en: string;
    price_jpy: number | null;
    price_usd: number | null;
    available: number;
  }>(
    `SELECT p.sku, p.name_ja, p.name_en, p.description_ja, p.description_en, p.price_jpy, p.price_usd,
            i.on_hand - i.reserved AS available
       FROM ec.products p JOIN ec.inventory i ON i.sku = p.sku WHERE p.active ORDER BY p.sku`,
  );
  const shipping = await db.query(`SELECT country, currency, amount FROM ec.shipping_rates ORDER BY country, currency`);
  return {
    updatedAt: now.toISOString(),
    shopName: config.shopName,
    cancelDays: config.cancelDays,
    returnDays: config.returnDays,
    maxQtyPerItem: config.maxQtyPerItem,
    shipping,
    products: products.map((p) => ({
      sku: p.sku,
      name: { ja: p.name_ja, en: p.name_en },
      description: { ja: p.description_ja, en: p.description_en },
      price: { jpy: p.price_jpy, usd: p.price_usd },
      inStock: p.available > 0,
    })),
  };
}
