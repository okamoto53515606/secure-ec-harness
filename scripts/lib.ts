import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs, parseEnv } from 'node:util';
import { CloudFormationClient, DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import type { AwsCredentialIdentity } from '@aws-sdk/types';
import { appName, loadSettings, stackName } from '../src/shared/settings';

export function cli() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      stage: { type: 'string', default: 'dev' },
      profile: { type: 'string' },
      apply: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (values.profile) process.env.AWS_PROFILE = values.profile;
  return { values, positionals, settings: loadSettings(values.stage) };
}

export function dotEnv(): Record<string, string | undefined> {
  return existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
}

export async function accountId(region: string) {
  return (await new STSClient({ region }).send(new GetCallerIdentityCommand({}))).Account!;
}

export async function stackOutputs(
  stage: string,
  region: string,
  credentials?: AwsCredentialIdentity,
): Promise<Record<string, string>> {
  const { Stacks } = await new CloudFormationClient({ region, credentials }).send(
    new DescribeStacksCommand({ StackName: stackName(stage) }),
  );
  return Object.fromEntries((Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey!, o.OutputValue!]));
}

export function cdk(args: string[]) {
  const result = spawnSync('npx', ['cdk', ...args], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`cdk ${args[0]} failed`);
}

export interface AdminResult {
  ok: boolean;
  data: unknown;
  error: { code: string; message: string } | null;
}

export async function invokeAdmin(
  stage: string,
  region: string,
  fn: string,
  action: string,
  params: unknown = {},
  dryRun?: boolean,
): Promise<AdminResult> {
  const response = await new LambdaClient({ region }).send(
    new InvokeCommand({
      FunctionName: `${appName(stage)}-admin-${fn}`,
      Payload: JSON.stringify({ action, params, dryRun, requestId: crypto.randomUUID() }),
    }),
  );
  const payload = JSON.parse(Buffer.from(response.Payload!).toString());
  if (response.FunctionError) throw new Error(`admin-${fn} crashed: ${payload.errorType}`);
  return payload;
}
