import { DomainError } from './log';

const fail = (field: string) => new DomainError('invalid_request', `invalid value: ${field}`);

export function object(value: unknown, field = 'body'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw fail(field);
  return value as Record<string, unknown>;
}

export function str(value: unknown, field: string, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw fail(field);
  return value;
}

export function text(value: unknown, field: string, max: number): string {
  // Control characters would allow header or CSV row injection.
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw fail(field);
  return value;
}

export function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw fail(field);
  return value;
}

export function oneOf<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw fail(field);
  return value as T;
}

export const SKU = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
export const ORDER_NO = /^SE-[0-9A-HJKMNP-TV-Z]{12}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const COUNTRY = /^[A-Z]{2}$/;
export const LOCALES = ['ja', 'en'] as const;
export const CURRENCIES = ['jpy', 'usd'] as const;
export type Locale = (typeof LOCALES)[number];
export type Currency = (typeof CURRENCIES)[number];
