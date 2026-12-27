import { orderAction } from '../domain/admin';
import { adminHandler } from './admin-envelope';
import { runtimeDeps } from './runtime';

const deps = runtimeDeps();

export const handler = adminHandler(
  {
    cancel: (params, dryRun) => orderAction(deps, 'cancel', params, dryRun),
    confirmReturn: (params, dryRun) => orderAction(deps, 'confirmReturn', params, dryRun),
    rejectReturn: (params, dryRun) => orderAction(deps, 'rejectReturn', params, dryRun),
    resendMail: (params, dryRun) => orderAction(deps, 'resendMail', params, dryRun),
  },
  ['cancel', 'confirmReturn', 'rejectReturn'],
);
