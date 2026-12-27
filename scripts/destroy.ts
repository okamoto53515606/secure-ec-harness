// Removes a non-production stage, including its Stripe event destination.
import Stripe from 'stripe';
import { appName, saveSettings, stackName } from '../src/shared/settings';
import { cdk, cli, dotEnv } from './lib';

const { settings } = cli();
if (settings.stage === 'prod') throw new Error('delete a production stack by hand');

cdk(['destroy', stackName(settings.stage), '-c', `stage=${settings.stage}`, '--force']);

const key = process.env.STRIPE_SECRET_KEY ?? dotEnv().STRIPE_SECRET_KEY;
if (key) {
  const stripe = new Stripe(key);
  for await (const destination of stripe.v2.core.eventDestinations.list()) {
    if (destination.name === appName(settings.stage)) await stripe.v2.core.eventDestinations.del(destination.id);
  }
}
saveSettings({ ...settings, stripeEventSourceName: '' });
