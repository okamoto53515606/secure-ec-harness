import { PGlite } from '@electric-sql/pglite';
import type { Deps, Mailer } from '../src/domain/deps';
import type { Db, Querier } from '../src/shared/db';
import type { CheckoutInput, Payments, SessionInfo } from '../src/shared/payments';
import { SCHEMA_STATEMENTS } from '../src/shared/schema';

export async function testDb(): Promise<Db> {
  const lite = new PGlite();
  // ASYNC index creation is DSQL-specific.
  for (const statement of SCHEMA_STATEMENTS) await lite.exec(statement.replace('INDEX ASYNC', 'INDEX'));
  const querier = (target: Pick<PGlite, 'query'>): Querier => ({
    query: async <T>(sql: string, params?: unknown[]) => (await target.query<T>(sql, params)).rows,
  });
  return {
    ...querier(lite),
    tx: <T>(fn: (q: Querier) => Promise<T>) => lite.transaction((tx) => fn(querier(tx))) as Promise<T>,
  };
}

export class FakePayments implements Payments {
  sessions = new Map<string, SessionInfo & { input: CheckoutInput }>();
  refunds: string[] = [];
  metadata = new Map<string, Record<string, string>>();
  failCreate = false;
  failRefund = false;

  async createSession(input: CheckoutInput) {
    if (this.failCreate) throw new Error('stripe down');
    const id = `cs_${this.sessions.size + 1}`;
    this.sessions.set(id, {
      id,
      input,
      status: 'open',
      paid: false,
      url: `https://checkout.stripe.test/${id}`,
      app: input.app,
      orderId: input.orderId,
      paymentIntentId: null,
      email: null,
      shipping: null,
    });
    return { id, url: `https://checkout.stripe.test/${id}` };
  }

  pay(id: string, shipping: Partial<SessionInfo['shipping']> = {}) {
    Object.assign(this.sessions.get(id)!, {
      status: 'complete',
      paid: true,
      paymentIntentId: `pi_${id}`,
      email: 'buyer@example.com',
      shipping: {
        name: 'Taro Yamada',
        phone: '+81312345678',
        postalCode: '100-0001',
        country: 'JP',
        state: 'Tokyo',
        city: 'Chiyoda',
        line1: '1-1',
        line2: '',
        ...shipping,
      },
    });
  }

  async getSession(id: string) {
    return this.sessions.get(id)!;
  }
  async expireSession(id: string) {
    this.sessions.get(id)!.status = 'expired';
  }
  async refund(paymentIntentId: string) {
    if (this.failRefund) throw new Error('refund failed');
    this.refunds.push(paymentIntentId);
  }
  async setMetadata(paymentIntentId: string, metadata: Record<string, string>) {
    this.metadata.set(paymentIntentId, metadata);
  }
  async getDisputePaymentIntent() {
    return 'pi_cs_1';
  }
}

export async function setup() {
  const db = await testDb();
  const payments = new FakePayments();
  const clock = { now: new Date('2027-01-10T00:00:00Z') };
  const sent: { to: string; subject: string; text: string }[] = [];
  const mailer: Mailer = { send: async (m) => void sent.push(m) };
  const deps: Deps = {
    db,
    payments,
    config: {
      app: 'sec-ec-test',
      shopName: 'Test Shop',
      returnDays: 10,
      cancelDays: 10,
      maxQtyPerItem: 10,
      maxTotal: { jpy: 100_000, usd: 100_000 },
    },
    siteUrl: async () => 'https://shop.example',
    now: () => clock.now,
    notifyMail: async () => {},
  };
  await db.query(
    `INSERT INTO ec.products (sku, name_ja, name_en, price_jpy, price_usd) VALUES ('TEE','Tシャツ','T-shirt',3000,2000)`,
  );
  await db.query(`INSERT INTO ec.inventory (sku, on_hand) VALUES ('TEE', 5)`);
  await db.query(`INSERT INTO ec.shipping_rates (country, currency, amount) VALUES ('JP','jpy',500)`);
  const passDays = (days: number) => (clock.now = new Date(clock.now.getTime() + days * 86_400_000));
  const stock = async () =>
    (await db.query<{ on_hand: number; reserved: number }>(`SELECT on_hand, reserved FROM ec.inventory`))[0];
  return { db, deps, payments, sent, mailer, passDays, stock };
}

export const checkoutBody = (overrides: Record<string, unknown> = {}) => ({
  country: 'JP',
  currency: 'jpy',
  locale: 'ja',
  requestId: crypto.randomUUID(),
  items: [{ sku: 'TEE', qty: 2 }],
  ...overrides,
});
