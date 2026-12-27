import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { afterAll, describe, expect, it } from 'vitest';
import { ShopStack } from '../cdk/stack';
import { DEFAULT_SETTINGS } from '../src/shared/settings';

const outdir = mkdtempSync(join(tmpdir(), 'sec-ec-cdk-'));
afterAll(() => rmSync(outdir, { recursive: true, force: true }));

// Bundling is skipped: these tests look at the infrastructure only.
const app = new App({ outdir, context: { 'aws:cdk:bundling-stacks': [] } });
const stack = new ShopStack(app, 'sec-ec-test', {
  env: { account: '111111111111', region: 'us-east-1' },
  settings: { ...DEFAULT_SETTINGS, stage: 'test', senderEmail: 'shop@example.com' },
});
const template = Template.fromStack(stack);
const resources = (type: string) => Object.values(template.findResources(type));

/** Actions granted to the role whose logical id starts with `prefix`. */
function actionsOf(prefix: string): string[] {
  return resources('AWS::IAM::Policy')
    .filter((p) => p.Properties.Roles.some((r: { Ref: string }) => r.Ref.startsWith(prefix)))
    .flatMap((p) => p.Properties.PolicyDocument.Statement)
    .flatMap((s: { Action: string | string[] }) => s.Action);
}

describe('stack security', () => {
  it('exposes only IAM-authenticated function URLs', () => {
    const urls = resources('AWS::Lambda::Url');
    expect(urls).toHaveLength(2);
    for (const url of urls) expect(url.Properties.AuthType).toBe('AWS_IAM');
  });

  it('blocks public access on every bucket and expires shipping files after a day', () => {
    for (const bucket of resources('AWS::S3::Bucket')) {
      expect(bucket.Properties.PublicAccessBlockConfiguration.BlockPublicPolicy).toBe(true);
    }
    template.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 1, Status: 'Enabled' })] },
    });
  });

  it('keeps every log for a limited time', () => {
    for (const group of resources('AWS::Logs::LogGroup')) expect(group.Properties.RetentionInDays).toBe(14);
  });

  it('gives the AI operator no way to read shipping files, secrets or the database', () => {
    const ops = actionsOf('OpsRole');
    expect(ops).toContain('lambda:InvokeFunction');
    expect(ops.filter((a) => /^(dsql|secretsmanager|kms:Decrypt)/.test(a))).toEqual([]);
    // S3 access is for the site bucket only.
    const s3Resources = JSON.stringify(
      resources('AWS::IAM::Policy').filter((p) => p.Properties.Roles[0].Ref.startsWith('OpsRole')),
    );
    expect(s3Resources).not.toContain('Shipping768');
    expect(actionsOf('ShipperRole')).not.toContain('lambda:InvokeFunction');
  });

  it('lets only the MFA-protected shipper role read shipping addresses', () => {
    const roles = resources('AWS::IAM::Role').filter((r) => r.Properties.RoleName === 'sec-ec-test-shipper');
    expect(roles[0]!.Properties.AssumeRolePolicyDocument.Statement[0].Condition).toEqual({
      Bool: { 'aws:MultiFactorAuthPresent': 'true' },
    });
    const denies = resources('AWS::S3::BucketPolicy')
      .flatMap((p) => p.Properties.PolicyDocument.Statement)
      .filter((s) => s.Effect === 'Deny' && [s.Action].flat().includes('s3:GetObject'));
    expect(denies).toHaveLength(1);
    expect(denies[0].Condition.ArnNotEquals['aws:PrincipalArn']['Fn::GetAtt'][0]).toMatch(/^ShipperRole/);
  });

  it('redacts client-written headers in WAF logs', () => {
    const [logging] = resources('AWS::WAFv2::LoggingConfiguration');
    const redacted = JSON.stringify(logging!.Properties.RedactedFields);
    for (const field of ['authorization', 'cookie', 'user-agent', 'referer', 'QueryString']) {
      expect(redacted).toContain(field);
    }
  });

  it('reserves database admin access for the setup function', () => {
    const admins = resources('AWS::IAM::Policy').filter((p) => JSON.stringify(p).includes('dsql:DbConnectAdmin'));
    expect(admins).toHaveLength(1);
    expect(admins[0]!.Properties.Roles[0].Ref).toMatch(/^AdminSetup/);
  });

  it('passes only identifiers from Stripe events to Lambda', () => {
    const withEvents = new ShopStack(new App({ outdir, context: { 'aws:cdk:bundling-stacks': [] } }), 'sec-ec-ev', {
      env: { account: '111111111111', region: 'us-east-1' },
      settings: { ...DEFAULT_SETTINGS, stage: 'ev', stripeEventSourceName: 'aws.partner/stripe.com/ed_test_x' },
    });
    const rules = Object.values(Template.fromStack(withEvents).findResources('AWS::Events::Rule'));
    const stripeRule = rules.find((r) => r.Properties.EventPattern)!;
    const transformer = stripeRule.Properties.Targets[0].InputTransformer;
    expect(Object.values(transformer.InputPathsMap).sort()).toEqual(
      ['$.detail.data.object.id', '$.detail.id', '$.detail.type'],
    );
  });
});
