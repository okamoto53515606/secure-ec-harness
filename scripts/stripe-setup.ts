// Creates the Stripe event destination that delivers events to Amazon EventBridge.
import Stripe from 'stripe';
import { STRIPE_EVENT_TYPES } from '../cdk/stack';
import { appName, saveSettings } from '../src/shared/settings';
import { accountId, cli, dotEnv } from './lib';

const { settings } = cli();
const key = process.env.STRIPE_SECRET_KEY ?? dotEnv().STRIPE_SECRET_KEY;
if (!key) throw new Error('set STRIPE_SECRET_KEY (environment or .env)');

const stripe = new Stripe(key);
const name = appName(settings.stage);
const account = await accountId(settings.region);

const existing: Stripe.V2.Core.EventDestination[] = [];
for await (const destination of stripe.v2.core.eventDestinations.list()) existing.push(destination);

let destination = existing.find((d) => d.name === name && d.type === 'amazon_eventbridge');
destination ??= await stripe.v2.core.eventDestinations.create({
  name,
  description: 'secure-ec-harness order events',
  type: 'amazon_eventbridge',
  event_payload: 'snapshot',
  snapshot_api_version: Stripe.API_VERSION,
  enabled_events: STRIPE_EVENT_TYPES as Stripe.V2.Core.EventDestinationCreateParams['enabled_events'],
  amazon_eventbridge: { aws_account_id: account, aws_region: settings.region },
});

const arn = destination.amazon_eventbridge!.aws_event_source_arn;
const sourceName = arn.slice(arn.indexOf('event-source/') + 'event-source/'.length);
saveSettings({ ...settings, stripeEventSourceName: sourceName });
console.log(`Stripe destination ${destination.id} (${destination.status}); saved the event source to config/${settings.stage}.json`);
