import { DomainError, errorName, log } from '../shared/log';
import { UUID, object } from '../shared/validate';

export interface AdminResponse {
  ok: boolean;
  data: unknown;
  error: { code: string; message: string } | null;
}

export type AdminActions = Record<string, (params: unknown, dryRun: boolean) => Promise<unknown>>;

/**
 * Envelope shared by all admin functions. They are reachable only through IAM `lambda:InvokeFunction`.
 * Actions listed in `guarded` do nothing unless `dryRun: false` is passed explicitly.
 */
export function adminHandler(actions: AdminActions, guarded: string[] = []) {
  return async (event: unknown): Promise<AdminResponse> => {
    let action = 'unknown';
    try {
      const request = object(event, 'request');
      const run = typeof request.action === 'string' && Object.hasOwn(actions, request.action) && actions[request.action];
      if (!run) throw new DomainError('unknown_action', `available actions: ${Object.keys(actions).join(', ')}`);
      action = request.action as string;
      const dryRun = guarded.includes(action) ? request.dryRun !== false : request.dryRun === true;
      const requestId = typeof request.requestId === 'string' && UUID.test(request.requestId) ? request.requestId : null;
      log('admin', { action, dryRun, requestId });
      const data = await run(request.params, dryRun);
      return { ok: true, data: { dryRun, result: data }, error: null };
    } catch (error) {
      if (error instanceof DomainError) {
        return { ok: false, data: null, error: { code: error.code, message: error.message } };
      }
      log('admin_failed', { action, error: errorName(error) });
      return { ok: false, data: null, error: { code: 'internal_error', message: errorName(error) } };
    }
  };
}
