import { executeAction, lookupAction } from '../domain/actions';
import { jsonRoutes } from './http';
import { runtimeDeps } from './runtime';

const deps = runtimeDeps();

export const handler = jsonRoutes({
  '/api/action/lookup': (body) => lookupAction(deps, body),
  '/api/action/execute': (body) => executeAction(deps, body),
});
