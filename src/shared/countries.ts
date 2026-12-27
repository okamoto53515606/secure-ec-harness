// EU, EEA and UK need a 14-day withdrawal flow that v1 does not implement.
const EU_EEA_UK = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
  'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB',
  // EU outermost regions and territories that have their own ISO codes
  'AX', 'GF', 'GP', 'MF', 'MQ', 'RE', 'YT',
];
const SANCTIONED = ['CU', 'IR', 'KP', 'SY', 'RU', 'BY'];

export const BLOCKED_COUNTRIES = new Set([...EU_EEA_UK, ...SANCTIONED]);
export const isSellableCountry = (code: string) => /^[A-Z]{2}$/.test(code) && !BLOCKED_COUNTRIES.has(code);
