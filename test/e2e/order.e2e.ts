// End-to-end test against a deployed non-production stage and the Stripe sandbox.
//   npx tsx test/e2e/order.e2e.ts [--stage dev]
// Order links are normally delivered by mail; here the test mints tokens directly in the database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import { chromium, type Page } from 'playwright';
import Stripe from 'stripe';
import { cli, dotEnv, invokeAdmin, stackOutputs } from '../../scripts/lib';
import { dsqlDb } from '../../src/shared/db';
import { hashToken, newToken } from '../../src/shared/ids';
import { placeOrder } from './checkout';

const { settings } = cli();
if (settings.stage === 'prod') throw new Error('never run against production');
const { stage, region } = settings;
const outputs = await stackOutputs(stage, region);
const site = outputs.SiteUrl!;
const stripeKey = dotEnv().STRIPE_SECRET_KEY!;
assert.match(stripeKey, /^sk_test_/);
const stripe = new Stripe(stripeKey);
const db = dsqlDb({ host: `${outputs.DbClusterId}.dsql.${region}.on.aws`, region, user: 'admin' });

async function admin<T>(fn: string, action: string, params: unknown = {}, dryRun?: boolean): Promise<T> {
  const response = await invokeAdmin(stage, region, fn, action, params, dryRun);
  assert.ok(response.ok, `${fn}.${action}: ${JSON.stringify(response.error)}`);
  return (response.data as { result: T }).result;
}

interface OrderRow {
  id: string;
  order_no: string;
  status: string;
  refunded_at: Date | null;
  stripe_payment_intent_id: string | null;
}
const orderRow = async (orderNo: string) =>
  (await db.query<OrderRow>(`SELECT * FROM ec.orders WHERE order_no = $1`, [orderNo]))[0]!;

async function waitFor<T>(label: string, probe: () => Promise<T | false>, seconds = 90): Promise<T> {
  for (let i = 0; i < seconds / 2; i++) {
    const value = await probe();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const stock = async () =>
  (await db.query<{ on_hand: number; reserved: number }>(`SELECT on_hand, reserved FROM ec.inventory WHERE sku = $1`, ['E2E-TEE']))[0]!;

/** Stands in for the mailed link. */
async function mintLink(orderNo: string, type: 'cancel' | 'return') {
  const token = newToken();
  const order = await orderRow(orderNo);
  await db.query(`INSERT INTO ec.action_tokens (token_hash, order_id, type, expires_at) VALUES ($1,$2,$3,$4)`, [
    hashToken(token),
    order.id,
    type,
    new Date(Date.now() + 3600_000),
  ]);
  return `${site}/action.html?lang=en#${token}`;
}

async function useLink(page: Page, url: string, expected: string) {
  await page.goto(url);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await page.getByText(`Done: ${expected}`).waitFor({ timeout: 30_000 });
}

// ---- setup -----------------------------------------------------------------
const s3 = new S3Client({ region });
const fixtures = [
  ...['index.html', 'cart.html', 'cart.js', 'action.html', 'action.js', 'thanks.html'].map((f) => [f, `test/fixtures/site/${f}`]),
  ['api.js', 'skills/ec-storefront/assets/api.js'],
] as const;
const existing = await s3
  .send(new GetObjectCommand({ Bucket: outputs.SiteBucket, Key: 'index.html' }))
  .then((o) => o.Body!.transformToString())
  .catch((error: Error) => {
    if (error.name === 'NoSuchKey') return undefined;
    throw error;
  });
if (existing !== undefined && existing !== readFileSync('test/fixtures/site/index.html', 'utf8')) {
  throw new Error(`stage "${stage}" already has a storefront; run the test on another stage`);
}
for (const [Key, file] of fixtures) {
  await s3.send(
    new PutObjectCommand({
      Bucket: outputs.SiteBucket,
      Key,
      Body: readFileSync(file),
      ContentType: Key.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
      CacheControl: 'no-cache',
    }),
  );
}
await admin('catalog', 'upsertProduct', { sku: 'E2E-TEE', nameJa: 'テストTシャツ', nameEn: 'E2E Tee', priceJpy: 1200 });
await admin('catalog', 'adjustStock', { sku: 'E2E-TEE', onHand: 10 });
await admin('catalog', 'setShippingRate', { country: 'JP', currency: 'jpy', amount: 500 });
await admin('catalog', 'publishCatalog');
const before = await stock();

const browser = await chromium.launch();
const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
const work = mkdtempSync(join(tmpdir(), 'sec-ec-e2e-'));
try {
  console.log('1. order -> cancel');
  const first = await placeOrder(page, site);
  await waitFor('paid', async () => (await orderRow(first)).status === 'paid');
  console.log(`   ${first} paid (Stripe -> EventBridge -> Lambda)`);
  assert.equal((await stock()).on_hand, before.on_hand - 2);
  await useLink(page, await mintLink(first, 'cancel'), 'cancelled');
  const cancelled = await waitFor('refund', async () => {
    const row = await orderRow(first);
    return row.refunded_at ? row : false;
  });
  const refunds = await stripe.refunds.list({ payment_intent: cancelled.stripe_payment_intent_id! });
  assert.equal(refunds.data.length, 1);
  assert.equal((await stock()).on_hand, before.on_hand);
  console.log('   cancelled, refunded, restocked');

  console.log('2. order -> ship -> return');
  const second = await placeOrder(page, site);
  await waitFor('paid', async () => (await orderRow(second)).status === 'paid');
  const exported = await admin<{ key: string; orderNos: string[] }>('shipping', 'export', { orderNos: [second] });
  assert.deepEqual(exported.orderNos, [second]);
  assert.ok(!JSON.stringify(exported).includes('Test Buyer'));

  // The person's part. Not even the deploying administrator may read the file directly.
  const denied = { name: /AccessDenied/ };
  await assert.rejects(s3.send(new GetObjectCommand({ Bucket: outputs.ShippingBucket, Key: exported.key })), denied);
  const assumeShipper = () =>
    new STSClient({ region }).send(new AssumeRoleCommand({ RoleArn: outputs.ShipperRoleArn, RoleSessionName: 'e2e' }));
  if (settings.shipperRequiresMfa) {
    await assert.rejects(assumeShipper(), denied);
    console.log('   shipper role needs MFA: skipping the download');
  } else {
    const { Credentials } = await assumeShipper();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      AWS_ACCESS_KEY_ID: Credentials!.AccessKeyId,
      AWS_SECRET_ACCESS_KEY: Credentials!.SecretAccessKey,
      AWS_SESSION_TOKEN: Credentials!.SessionToken,
      SHIPPING_DIR: work,
    };
    delete env.AWS_PROFILE;
    execFileSync('npm', ['run', '-s', 'shipping', '--', 'download', exported.key, '--stage', stage], { env });
    const csv = readFileSync(join(work, exported.key.split('/')[1]!), 'utf8');
    assert.match(csv, new RegExp(`${second},Test Buyer,.*100-0001.*E2E-TEE x 2`));
    console.log('   shipper role downloaded the addresses');
  }
  const results = join(work, `results-${Date.now()}.csv`);
  writeFileSync(results, `order_no,carrier,tracking_number\n${second},Yamato,1234-5678-9012\n`);
  execFileSync('npm', ['run', '-s', 'shipping', '--', 'upload', results, '--stage', stage]);
  const imported = await admin<{ shipped: string[]; errors: unknown[] }>('shipping', 'importResults', {
    key: `imports/${results.split('/').pop()}`,
  });
  assert.deepEqual(imported, { shipped: [second], errors: [] });
  console.log('   exported (no personal data returned), shipped');

  await useLink(page, await mintLink(second, 'return'), 'return_requested');
  const preview = await admin<{ wouldRefund: boolean }>('order', 'confirmReturn', { orderNo: second });
  assert.equal(preview.wouldRefund, true);
  assert.equal((await orderRow(second)).status, 'return_requested');
  await admin('order', 'confirmReturn', { orderNo: second, restock: true }, false);
  assert.ok((await orderRow(second)).refunded_at);
  const intent = await stripe.paymentIntents.retrieve((await orderRow(second)).stripe_payment_intent_id!);
  assert.equal(intent.metadata.status, 'returned');
  assert.equal(intent.metadata.tracking_number, '1234-5678-9012');
  assert.equal((await stock()).on_hand, before.on_hand);
  console.log('   return requested, refunded, Stripe metadata updated');

  const report = await admin<{ rows: unknown[] }>('query', 'sql', {
    sql: `SELECT order_no, status FROM reporting.orders WHERE order_no IN ('${first}','${second}') ORDER BY status`,
  });
  assert.equal(report.rows.length, 2);

  console.log('3. abandoned checkout and 30-day deletion');
  const reservedBefore = (await stock()).reserved;
  await page.goto(`${site}/cart.html?lang=en`);
  await page.locator('input[name="E2E-TEE"]').fill('1');
  await page.locator('#destination').selectOption('JP:jpy');
  await page.getByRole('button', { name: 'Checkout' }).click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 });
  assert.equal((await stock()).reserved, reservedBefore + 1);
  const [pending] = await db.query<{ id: string; stripe_session_id: string }>(
    `SELECT id, stripe_session_id FROM ec.orders WHERE status = 'pending_payment' ORDER BY created_at DESC LIMIT 1`,
  );
  // Age every unpaid order, including leftovers of earlier runs, past the timeout.
  await db.query(`UPDATE ec.orders SET created_at = $1 WHERE status = 'pending_payment'`, [new Date(Date.now() - 3600_000)]);
  // Pretend the two finished orders were closed 31 days ago.
  await db.query(`UPDATE ec.orders SET closed_at = $1 WHERE order_no IN ($2,$3)`, [
    new Date(Date.now() - 31 * 86_400_000),
    first,
    second,
  ]);
  const lambda = new LambdaClient({ region });
  const cleanup = await lambda.send(new InvokeCommand({ FunctionName: `sec-ec-${stage}-cleanup` }));
  assert.equal(cleanup.FunctionError, undefined);
  assert.equal((await stripe.checkout.sessions.retrieve(pending!.stripe_session_id)).status, 'expired');
  assert.equal((await stock()).reserved, 0);
  const left = await db.query(`SELECT 1 FROM ec.orders WHERE order_no IN ($1,$2) OR id = $3`, [first, second, pending!.id]);
  assert.equal(left.length, 0);
  console.log('   session expired, stock released, old orders physically deleted');

  console.log('4. permissions of the ops role');
  const { Credentials } = await new STSClient({ region }).send(
    new AssumeRoleCommand({ RoleArn: outputs.OpsRoleArn, RoleSessionName: 'e2e' }),
  );
  const asOps = {
    region,
    credentials: {
      accessKeyId: Credentials!.AccessKeyId!,
      secretAccessKey: Credentials!.SecretAccessKey!,
      sessionToken: Credentials!.SessionToken!,
    },
  };
  const invoke = (name: string) =>
    new LambdaClient(asOps).send(
      new InvokeCommand({
        FunctionName: `sec-ec-${stage}-${name}`,
        Payload: JSON.stringify({ action: 'sql', params: { sql: 'SELECT 1 AS one' } }),
      }),
    );
  assert.equal((await invoke('admin-query')).FunctionError, undefined);
  await assert.rejects(invoke('admin-setup'), denied);
  await assert.rejects(invoke('cleanup'), denied);
  await assert.rejects(
    new S3Client(asOps).send(new GetObjectCommand({ Bucket: outputs.ShippingBucket, Key: exported.key })),
    denied,
  );
  await assert.rejects(
    new SecretsManagerClient(asOps).send(new GetSecretValueCommand({ SecretId: outputs.StripeSecretArn })),
    denied,
  );
  console.log('   can run admin functions; cannot set up, read shipping files or secrets');
  console.log('E2E passed');
} catch (error) {
  await page.screenshot({ path: join(tmpdir(), 'sec-ec-e2e-failure.png'), fullPage: true }).catch(() => {});
  console.error(`page: ${page.url().split('#')[0]}`);
  throw error;
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
process.exit(0);
