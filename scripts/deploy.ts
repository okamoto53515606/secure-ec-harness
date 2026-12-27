// Deploys a stage and performs the steps CloudFormation cannot: PITR, Stripe key, schema, SES identities.
import { DSQLClient, UpdateClusterCommand } from '@aws-sdk/client-dsql';
import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { CreateEmailIdentityCommand, GetEmailIdentityCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { saveSettings, stackName } from '../src/shared/settings';
import { cdk, cli, dotEnv, invokeAdmin, stackOutputs } from './lib';

const { settings } = cli();
const { stage, region } = settings;
const env = dotEnv();

settings.senderEmail ||= env.SES_SENDER_EMAIL ?? '';
saveSettings(settings);

cdk([
  'deploy',
  stackName(stage),
  '-c',
  `stage=${stage}`,
  '--require-approval',
  stage === 'prod' ? 'broadening' : 'never',
]);
const outputs = await stackOutputs(stage, region);

await new DSQLClient({ region }).send(
  new UpdateClusterCommand({ identifier: outputs.DbClusterId!, recoveryPeriodInDays: 7 }),
);

const secrets = new SecretsManagerClient({ region });
const current = await secrets.send(new GetSecretValueCommand({ SecretId: outputs.StripeSecretArn! }));
const key = env.STRIPE_SECRET_KEY;
// Only sandbox keys are copied from .env, and never into production, where a person registers the key.
if (
  stage !== 'prod' &&
  key &&
  /^(sk|rk)_test_/.test(key) &&
  current.SecretString !== key &&
  !/_live_/.test(current.SecretString ?? '')
) {
  await secrets.send(new PutSecretValueCommand({ SecretId: outputs.StripeSecretArn!, SecretString: key }));
  console.log('Stripe sandbox key stored in Secrets Manager');
} else if (!/^(sk|rk)_/.test(current.SecretString ?? '')) {
  console.log(`Register the Stripe key in Secrets Manager: ${outputs.StripeSecretArn}`);
}

const setup = await invokeAdmin(stage, region, 'setup', 'migrate');
if (!setup.ok) throw new Error(`migration failed: ${setup.error?.message}`);
console.log('Database schema and roles are up to date');

const ses = new SESv2Client({ region });
for (const address of [settings.senderEmail, env.TEST_RECIPIENT_EMAIL]) {
  if (!address) continue;
  const identity = await ses.send(new GetEmailIdentityCommand({ EmailIdentity: address })).catch(() => undefined);
  if (!identity) {
    await ses.send(new CreateEmailIdentityCommand({ EmailIdentity: address }));
    console.log('SES sent a verification e-mail; open its link to finish');
  } else if (!identity.VerifiedForSendingStatus) {
    console.log('An SES address is still waiting for verification');
  }
}
if (!settings.senderEmail) console.log(`senderEmail is empty in config/${stage}.json: mail stays queued`);
console.log(`Site: ${outputs.SiteUrl}`);
