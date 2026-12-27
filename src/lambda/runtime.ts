import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import type { Deps } from '../domain/deps';
import { dsqlDb } from '../shared/db';
import { stripePayments } from '../shared/payments';

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

const region = () => env('AWS_REGION');

export function database() {
  return dsqlDb({ host: env('DB_HOST'), region: region(), user: env('DB_USER') });
}

async function stripeKey(): Promise<string> {
  const { SecretString } = await new SecretsManagerClient({}).send(
    new GetSecretValueCommand({ SecretId: env('STRIPE_SECRET_ARN') }),
  );
  if (!SecretString || !/^(sk|rk)_(test|live)_/.test(SecretString)) throw new Error('Stripe key is not configured');
  return SecretString;
}

let siteUrl: string | undefined;

/** Read at run time: passing the distribution domain as an env var would create a dependency cycle. */
async function readSiteUrl() {
  if (!siteUrl) {
    const { Parameter } = await new SSMClient({}).send(new GetParameterCommand({ Name: env('SITE_URL_PARAM') }));
    siteUrl = Parameter!.Value!;
  }
  return siteUrl;
}

async function notifyMail() {
  const name = process.env.MAIL_FUNCTION;
  if (!name) return;
  await new LambdaClient({}).send(new InvokeCommand({ FunctionName: name, InvocationType: 'Event' }));
}

export function runtimeDeps(): Deps {
  return {
    db: database(),
    payments: stripePayments(stripeKey),
    config: {
      app: env('APP_NAME'),
      shopName: env('SHOP_NAME'),
      returnDays: Number(env('RETURN_DAYS')),
      cancelDays: Number(env('CANCEL_DAYS')),
      maxQtyPerItem: Number(env('MAX_QTY_PER_ITEM')),
      maxTotal: { jpy: Number(env('MAX_TOTAL_JPY')), usd: Number(env('MAX_TOTAL_USD')) },
    },
    siteUrl: readSiteUrl,
    now: () => new Date(),
    notifyMail,
  };
}
