import { createHash, randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Random, non-sequential order number so orders cannot be enumerated or counted. */
export function newOrderNo(): string {
  return 'SE-' + [...randomBytes(12)].map((b) => CROCKFORD[b % 32]).join('');
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
