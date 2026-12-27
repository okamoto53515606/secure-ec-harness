import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Deployment settings, one file per stage in `config/<stage>.json` (not committed). */
export interface Settings {
  stage: string;
  region: string;
  shopName: string;
  /** Verified SES sender address. Mail stays queued until it is set. */
  senderEmail: string;
  returnDays: number;
  cancelDays: number;
  maxQtyPerItem: number;
  maxTotalJpy: number;
  maxTotalUsd: number;
  /** Requests per IP per 5 minutes on /api/*. */
  apiRateLimit: number;
  wafChallenge: boolean;
  /** Require MFA to assume the role that reads shipping addresses. Always on for `prod`. */
  shipperRequiresMfa: boolean;
  /** Set by `npm run stripe:setup`. */
  stripeEventSourceName: string;
  /** Custom domain URL. Empty means the CloudFront domain. */
  siteUrl: string;
}

export const DEFAULT_SETTINGS: Settings = {
  stage: 'dev',
  region: 'us-east-1',
  shopName: 'My Shop',
  senderEmail: '',
  returnDays: 10,
  cancelDays: 10,
  maxQtyPerItem: 10,
  maxTotalJpy: 500_000,
  maxTotalUsd: 500_000,
  apiRateLimit: 100,
  wafChallenge: true,
  shipperRequiresMfa: true,
  stripeEventSourceName: '',
  siteUrl: '',
};

export const appName = (stage: string) => `sec-ec-${stage}`;
export const stackName = appName;

const root = resolve(import.meta.dirname, '../..');
export const configPath = (file: string) => resolve(root, 'config', file);

export function loadSettings(stage: string): Settings {
  if (!/^[a-z][a-z0-9]{0,9}$/.test(stage)) throw new Error(`invalid stage name: ${stage}`);
  const path = configPath(`${stage}.json`);
  const saved = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Partial<Settings>) : {};
  return { ...DEFAULT_SETTINGS, ...saved, stage };
}

export function saveSettings(settings: Settings): void {
  mkdirSync(configPath('.'), { recursive: true });
  writeFileSync(configPath(`${settings.stage}.json`), `${JSON.stringify(settings, null, 2)}\n`);
}
