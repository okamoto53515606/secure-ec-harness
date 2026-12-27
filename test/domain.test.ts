import { describe, expect, it } from 'vitest';
import { executeAction, lookupAction } from '../src/domain/actions';
import { orderAction, readOnlyQuery } from '../src/domain/admin';
import { adjustStock, buildCatalog, setShippingRate } from '../src/domain/catalog';
import { createCheckout } from '../src/domain/checkout';
import { runCleanup } from '../src/domain/cleanup';
import { handleStripeEvent } from '../src/domain/events';
import { processOutbox } from '../src/domain/mail';
import { csvCell, exportShipments, importResults, type FileStore } from '../src/domain/shipping';
import { checkoutBody, setup } from './helpers';

type Shop = Awaited<ReturnType<typeof setup>>;

const completed = (objectId: string) => ({ id: 'evt', type: 'checkout.session.completed', objectId });
const tokenIn = (text: string) => /#([A-Za-z0-9_-]{43})/.exec(text)![1]!;
const orderRow = async (shop: Shop) =>
  (await shop.db.query<{ order_no: string; status: string; refunded_at: Date | null }>(`SELECT * FROM ec.orders`))[0]!;

async function paidOrder(shop: Shop) {
  await createCheckout(shop.deps, checkoutBody());
  shop.payments.pay('cs_1');
  await handleStripeEvent(shop.deps, completed('cs_1'));
  await processOutbox(shop.deps, shop.mailer);
  return (await orderRow(shop)).order_no;
}

function memoryStore() {
  const files = new Map<string, string>();
  const store: FileStore = {
    put: async (k, b) => void files.set(k, b),
    get: async (k) => files.get(k)!,
    delete: async (k) => void files.delete(k),
  };
  return { files, store };
}

async function shippedOrder(shop: Shop) {
  const orderNo = await paidOrder(shop);
  const { files, store } = memoryStore();
  await exportShipments(shop.deps, store, {}, false);
  files.set('imports/r.csv', `order_no,carrier,tracking_number\n${orderNo},Yamato,1234-5678\n`);
  await importResults(shop.deps, store, { key: 'imports/r.csv' }, false);
  await processOutbox(shop.deps, shop.mailer);
  return orderNo;
}

describe('checkout', () => {
  it('reserves stock, prices on the server and is idempotent', async () => {
    const shop = await setup();
    const body = checkoutBody({ items: [{ sku: 'TEE', qty: 2, price: 1 }] });
    const first = await createCheckout(shop.deps, body);
    const second = await createCheckout(shop.deps, body);
    expect(second).toEqual(first);
    expect(await shop.stock()).toEqual({ on_hand: 5, reserved: 2 });
    expect(shop.payments.sessions.get('cs_1')!.input.items[0]!.unitPrice).toBe(3000);
  });

  it('rejects overselling, blocked countries and excess quantities without side effects', async () => {
    const shop = await setup();
    await expect(createCheckout(shop.deps, checkoutBody({ items: [{ sku: 'TEE', qty: 6 }] }))).rejects.toMatchObject({
      code: 'out_of_stock',
    });
    await expect(createCheckout(shop.deps, checkoutBody({ country: 'DE' }))).rejects.toMatchObject({
      code: 'unavailable_country',
    });
    await expect(createCheckout(shop.deps, checkoutBody({ items: [{ sku: 'TEE', qty: 11 }] }))).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(await shop.stock()).toEqual({ on_hand: 5, reserved: 0 });
  });

  it('releases the reservation when Stripe fails', async () => {
    const shop = await setup();
    shop.payments.failCreate = true;
    await expect(createCheckout(shop.deps, checkoutBody())).rejects.toMatchObject({ code: 'payment_unavailable' });
    expect(await shop.stock()).toEqual({ on_hand: 5, reserved: 0 });
    expect(await shop.db.query(`SELECT 1 FROM ec.orders`)).toHaveLength(0);
  });
});

describe('payment events', () => {
  it('marks the order paid exactly once and mails a cancel link', async () => {
    const shop = await setup();
    await paidOrder(shop);
    await handleStripeEvent(shop.deps, completed('cs_1'));
    await processOutbox(shop.deps, shop.mailer);
    expect(await shop.stock()).toEqual({ on_hand: 3, reserved: 0 });
    expect(shop.sent).toHaveLength(1);
    expect(shop.sent[0]!.to).toBe('buyer@example.com');
    expect(shop.sent[0]!.text).toContain('https://shop.example/action.html?lang=ja#');
  });

  it('retries a failed mail with a growing delay', async () => {
    const shop = await setup();
    await createCheckout(shop.deps, checkoutBody());
    shop.payments.pay('cs_1');
    await handleStripeEvent(shop.deps, completed('cs_1'));
    const broken = { send: async () => Promise.reject(new Error('ses down')) };
    expect(await processOutbox(shop.deps, broken)).toEqual({ sent: 0, failed: 1 });
    expect(await processOutbox(shop.deps, shop.mailer)).toEqual({ sent: 0, failed: 0 });
    shop.passDays(3 / 1440);
    expect(await processOutbox(shop.deps, shop.mailer)).toEqual({ sent: 1, failed: 0 });
  });

  it('ignores sessions of another app', async () => {
    const shop = await setup();
    await createCheckout(shop.deps, checkoutBody());
    shop.payments.pay('cs_1');
    shop.payments.sessions.get('cs_1')!.app = 'sec-ec-other';
    await handleStripeEvent(shop.deps, completed('cs_1'));
    expect((await orderRow(shop)).status).toBe('pending_payment');
  });

  it('never stores personal data', async () => {
    const shop = await setup();
    await shippedOrder(shop);
    const tables = await shop.db.query<{ t: string }>(
      `SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'ec'`,
    );
    let dump = '';
    for (const { t } of tables) dump += JSON.stringify(await shop.db.query(`SELECT * FROM ec.${t}`));
    expect(dump).not.toMatch(/buyer@example|Yamada|100-0001|Chiyoda|312345678/);
    expect(dump).not.toContain(tokenIn(shop.sent[0]!.text));
  });
});

describe('cancel and return links', () => {
  it('cancels once, restocks and refunds', async () => {
    const shop = await setup();
    await paidOrder(shop);
    const token = tokenIn(shop.sent[0]!.text);
    expect(await lookupAction(shop.deps, { token })).toMatchObject({ type: 'cancel', actionable: true });
    await executeAction(shop.deps, { token, reasonCode: 'changed_mind' });
    await expect(executeAction(shop.deps, { token, reasonCode: 'changed_mind' })).rejects.toMatchObject({
      code: 'not_actionable',
    });
    expect(await shop.stock()).toEqual({ on_hand: 5, reserved: 0 });
    expect(shop.payments.refunds).toEqual(['pi_cs_1']);
    expect((await orderRow(shop)).refunded_at).not.toBeNull();
    const [sales] = await shop.db.query<{ qty: number; amount: number }>(`SELECT qty, amount FROM ec.sales_daily`);
    expect(sales).toEqual({ qty: 0, amount: 0 });
  });

  it('expires after 10 days', async () => {
    const shop = await setup();
    await paidOrder(shop);
    shop.passDays(10.01);
    await expect(
      executeAction(shop.deps, { token: tokenIn(shop.sent[0]!.text), reasonCode: 'other' }),
    ).rejects.toMatchObject({ code: 'not_actionable' });
  });

  it('cannot cancel once shipping is being prepared', async () => {
    const shop = await setup();
    await paidOrder(shop);
    await exportShipments(shop.deps, memoryStore().store, {}, false);
    await expect(
      executeAction(shop.deps, { token: tokenIn(shop.sent[0]!.text), reasonCode: 'other' }),
    ).rejects.toMatchObject({ code: 'not_actionable' });
    expect(shop.payments.refunds).toHaveLength(0);
  });

  it('handles a return from request to refund', async () => {
    const shop = await setup();
    const orderNo = await shippedOrder(shop);
    const shippedMail = shop.sent.find((m) => m.text.includes('1234-5678'))!;
    await executeAction(shop.deps, { token: tokenIn(shippedMail.text), reasonCode: 'defective' });
    expect((await orderRow(shop)).status).toBe('return_requested');
    expect(shop.payments.refunds).toHaveLength(0);
    await orderAction(shop.deps, 'confirmReturn', { orderNo, restock: true }, false);
    expect(await shop.stock()).toEqual({ on_hand: 5, reserved: 0 });
    expect(shop.payments.refunds).toEqual(['pi_cs_1']);
    expect(shop.payments.metadata.get('pi_cs_1')!.status).toBe('returned');
  });
});

describe('cleanup', () => {
  it('releases abandoned checkouts and recovers paid ones whose event was lost', async () => {
    const shop = await setup();
    await createCheckout(shop.deps, checkoutBody());
    await createCheckout(shop.deps, checkoutBody({ items: [{ sku: 'TEE', qty: 1 }] }));
    shop.payments.pay('cs_2');
    shop.passDays(1 / 24);
    await runCleanup(shop.deps);
    expect(shop.payments.sessions.get('cs_1')!.status).toBe('expired');
    expect(await shop.db.query(`SELECT status FROM ec.orders`)).toEqual([{ status: 'paid' }]);
    expect(await shop.stock()).toEqual({ on_hand: 4, reserved: 0 });
  });

  it('deletes orders 30 days after they close, keeping unrefunded ones', async () => {
    const shop = await setup();
    await shippedOrder(shop);
    shop.passDays(39);
    expect((await runCleanup(shop.deps)).purged).toBe(0);
    shop.passDays(2);
    expect((await runCleanup(shop.deps)).purged).toBe(1);
    for (const table of ['orders', 'order_items', 'action_tokens', 'mail_outbox']) {
      expect(await shop.db.query(`SELECT 1 FROM ec.${table}`)).toHaveLength(0);
    }
    expect(await shop.db.query(`SELECT 1 FROM ec.sales_daily`)).toHaveLength(1);
  });

  it('retries a failed refund and does not delete before it succeeds', async () => {
    const shop = await setup();
    await paidOrder(shop);
    shop.payments.failRefund = true;
    await executeAction(shop.deps, { token: tokenIn(shop.sent[0]!.text), reasonCode: 'other' });
    shop.passDays(31);
    expect((await runCleanup(shop.deps)).purged).toBe(0);
    shop.payments.failRefund = false;
    expect(await runCleanup(shop.deps)).toMatchObject({ refunded: 1, purged: 1 });
  });
});

describe('shipping files', () => {
  it('exports addresses to the store only and neutralises formulas', async () => {
    const shop = await setup();
    await createCheckout(shop.deps, checkoutBody());
    shop.payments.pay('cs_1', { name: '=HYPERLINK("x")' });
    await handleStripeEvent(shop.deps, completed('cs_1'));
    const { files, store } = memoryStore();
    const result = await exportShipments(shop.deps, store, {}, false);
    expect(JSON.stringify(result)).not.toMatch(/HYPERLINK|Chiyoda/);
    expect(files.get(result.key!)).toContain(`"'=HYPERLINK(""x"")",+81312345678`);
    expect(csvCell('+1+cmd')).toBe("'+1+cmd");
  });

  it('reports bad import rows without echoing their content', async () => {
    const shop = await setup();
    const { files, store } = memoryStore();
    files.set('imports/r.csv', 'order_no,carrier,tracking_number\nTaro Yamada,Tokyo,090\n');
    const result = await importResults(shop.deps, store, { key: 'imports/r.csv' }, false);
    expect(result.errors).toEqual([{ row: 2, code: 'invalid_row' }]);
    files.set('imports/h.csv', 'name,address\nTaro,Tokyo\n');
    await expect(importResults(shop.deps, store, { key: 'imports/h.csv' }, false)).rejects.toMatchObject({
      code: 'invalid_csv',
    });
  });
});

describe('admin', () => {
  it('keeps stock at or above reservations and honours dry runs', async () => {
    const shop = await setup();
    await createCheckout(shop.deps, checkoutBody());
    await expect(adjustStock(shop.db, { sku: 'TEE', onHand: 1 }, false)).rejects.toMatchObject({ code: 'invalid_stock' });
    await adjustStock(shop.db, { sku: 'TEE', delta: 10 }, true);
    expect((await shop.stock())!.on_hand).toBe(5);
    await expect(setShippingRate(shop.db, { country: 'FR', currency: 'jpy', amount: 1 }, false)).rejects.toMatchObject({
      code: 'unavailable_country',
    });
    const catalog = await buildCatalog(shop.db, shop.deps.config, shop.deps.now());
    expect(catalog.products[0]).toMatchObject({ sku: 'TEE', inStock: true });
    expect(JSON.stringify(catalog)).not.toContain('on_hand');
  });

  it('accepts only SELECT statements', async () => {
    const shop = await setup();
    await expect(readOnlyQuery(shop.db, { sql: 'DELETE FROM ec.orders' })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(await readOnlyQuery(shop.db, { sql: 'WITH a AS (SELECT sku FROM reporting.products) SELECT * FROM a;' })).toEqual({
      rows: [{ sku: 'TEE' }],
      truncated: false,
    });
  });
});
