// npm run admin -- <catalog|order|shipping|query|setup> <action> ['<json params>'] [--apply|--dry-run] [--stage dev]
import { cli, invokeAdmin } from './lib';

const { values, positionals, settings } = cli();
const [fn, action, json = '{}'] = positionals;
if (!fn || !action) {
  console.error(`usage: npm run admin -- <catalog|order|shipping|query|setup> <action> ['<json>'] [--apply|--dry-run]`);
  process.exit(1);
}
const dryRun = values.apply ? false : values['dry-run'] ? true : undefined;
const result = await invokeAdmin(settings.stage, settings.region, fn, action, JSON.parse(json), dryRun);
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
