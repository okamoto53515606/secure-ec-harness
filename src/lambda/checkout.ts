import { createCheckout } from '../domain/checkout';
import { jsonRoutes } from './http';
import { runtimeDeps } from './runtime';

const deps = runtimeDeps();

export const handler = jsonRoutes({
  '/api/checkout': (body) => createCheckout(deps, body),
});
