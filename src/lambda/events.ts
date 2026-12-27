import { handleStripeEvent, type StripeEventRef } from '../domain/events';
import { log } from '../shared/log';
import { runtimeDeps } from './runtime';

const deps = runtimeDeps();

export async function handler(event: StripeEventRef) {
  log('stripe_event', { id: event.id, type: event.type });
  await handleStripeEvent(deps, event);
}
