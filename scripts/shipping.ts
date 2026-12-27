// For people, not for the AI: these files contain names and addresses.
//   npm run shipping -- download exports/<file>.csv --profile shop-shipper
//   npm run shipping -- upload results.csv --profile shop-shipper
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { cli, stackOutputs } from './lib';

const { positionals, settings } = cli();
const [command, target] = positionals;
if (!target || (command !== 'download' && command !== 'upload')) {
  console.error('usage: npm run shipping -- download <key> | upload <file.csv>');
  process.exit(1);
}

// Resolved once: an MFA code cannot be used twice.
const credentials = await fromNodeProviderChain({
  mfaCodeProvider: async (serial) => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr });
    const code = await prompt.question(`MFA code for ${serial}: `);
    prompt.close();
    return code.trim();
  },
})();
const { ShippingBucket: Bucket } = await stackOutputs(settings.stage, settings.region, credentials);
const s3 = new S3Client({ region: settings.region, credentials });

if (command === 'download') {
  const object = await s3.send(new GetObjectCommand({ Bucket, Key: target }));
  // Outside the project, which is the AI's workspace.
  const directory = process.env.SHIPPING_DIR || join(homedir(), 'sec-ec-shipping');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, basename(target));
  writeFileSync(path, await object.Body!.transformToByteArray(), { mode: 0o600 });
  console.log(`Saved ${path}. Delete it after use: it contains personal data.`);
} else {
  const Key = `imports/${basename(target).replace(/[^A-Za-z0-9._-]/g, '_')}`;
  await s3.send(new PutObjectCommand({ Bucket, Key, Body: readFileSync(target), ContentType: 'text/csv' }));
  console.log(`Uploaded. Import it with key: ${Key}`);
}
