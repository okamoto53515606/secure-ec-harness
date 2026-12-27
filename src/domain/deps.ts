import type { Db } from '../shared/db';
import type { Payments } from '../shared/payments';

export interface ShopConfig {
  /** `sec-ec-<stage>`; also tags Stripe objects so that stages do not process each other's events. */
  app: string;
  shopName: string;
  returnDays: number;
  cancelDays: number;
  maxQtyPerItem: number;
  maxTotal: { jpy: number; usd: number };
}

export interface Mailer {
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

export interface Deps {
  db: Db;
  payments: Payments;
  config: ShopConfig;
  siteUrl(): Promise<string>;
  now(): Date;
  /** Wakes the mail worker. Delivery is retried on a schedule, so failures are not fatal. */
  notifyMail(): Promise<void>;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
export const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);
