import { resolve } from 'node:path';
import {
  ArnFormat,
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  Tags,
  type StackProps,
} from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dsql from 'aws-cdk-lib/aws-dsql';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import type { Construct } from 'constructs';
import { appName, type Settings } from '../src/shared/settings';

export const STRIPE_EVENT_TYPES = [
  'checkout.session.completed',
  'checkout.session.expired',
  'charge.dispute.created',
];

export class ShopStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps & { settings: Settings }) {
    super(scope, id, props);
    const { settings } = props;
    const name = appName(settings.stage);
    const prod = settings.stage === 'prod';
    const removalPolicy = prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    Tags.of(this).add('app', name);

    // ---- data -------------------------------------------------------------
    const cluster = new dsql.CfnCluster(this, 'Db', {
      deletionProtectionEnabled: prod,
      tags: [{ key: 'Name', value: name }],
    });
    cluster.applyRemovalPolicy(removalPolicy);

    const stripeSecret = new secrets.Secret(this, 'StripeKey', {
      description: `${name}: Stripe secret or restricted key (set after deployment)`,
      removalPolicy,
    });

    const bucketDefaults = {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy,
      autoDeleteObjects: !prod,
    };
    const siteBucket = new s3.Bucket(this, 'Site', bucketDefaults);
    const shippingKey = new kms.Key(this, 'ShippingKey', {
      description: `${name}: shipping files`,
      enableKeyRotation: true,
      removalPolicy,
      pendingWindow: Duration.days(7),
    });
    // Holds names and addresses, so objects expire after one day.
    const shippingBucket = new s3.Bucket(this, 'Shipping', {
      ...bucketDefaults,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: shippingKey,
      bucketKeyEnabled: true,
      lifecycleRules: [{ expiration: Duration.days(1), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    });

    // ---- functions --------------------------------------------------------
    const siteUrlParameter = `/sec-ec/${settings.stage}/site-url`;
    const shopEnv = {
      APP_NAME: name,
      SHOP_NAME: settings.shopName,
      RETURN_DAYS: String(settings.returnDays),
      CANCEL_DAYS: String(settings.cancelDays),
      MAX_QTY_PER_ITEM: String(settings.maxQtyPerItem),
      MAX_TOTAL_JPY: String(settings.maxTotalJpy),
      MAX_TOTAL_USD: String(settings.maxTotalUsd),
      SITE_URL_PARAM: siteUrlParameter,
      STRIPE_SECRET_ARN: stripeSecret.secretArn,
    };

    const createFunction = (
      id: string,
      file: string,
      environment: Record<string, string>,
      options: Partial<lambda.FunctionOptions> = {},
    ) =>
      new NodejsFunction(this, id, {
        functionName: `${name}-${file}`,
        entry: resolve(import.meta.dirname, `../src/lambda/${file}.ts`),
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: 512,
        timeout: Duration.seconds(30),
        logGroup: new logs.LogGroup(this, `${id}Logs`, {
          logGroupName: `/aws/lambda/${name}-${file}`,
          retention: logs.RetentionDays.TWO_WEEKS,
          removalPolicy,
        }),
        // Bundle every dependency so that the lockfile decides what runs.
        bundling: { externalModules: ['pg-native'], target: 'node24' },
        environment,
        ...options,
      });

    /** IAM authentication to DSQL with a per-function database role. */
    const roleArns: Record<string, string[]> = {};
    const useDatabase = (fn: NodejsFunction, role: string) => {
      fn.addEnvironment('DB_HOST', cluster.attrEndpoint);
      fn.addEnvironment('DB_USER', role);
      fn.addToRolePolicy(
        new iam.PolicyStatement({ actions: ['dsql:DbConnect'], resources: [cluster.attrResourceArn] }),
      );
      (roleArns[role] ??= []).push(fn.role!.roleArn);
    };

    const useShop = (fn: NodejsFunction) => {
      stripeSecret.grantRead(fn);
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: siteUrlParameter.slice(1) })],
        }),
      );
    };

    const mail = createFunction(
      'Mail',
      'mail',
      { ...shopEnv, SENDER_EMAIL: settings.senderEmail },
      { timeout: Duration.seconds(60) },
    );
    useDatabase(mail, 'ec_mail');
    useShop(mail);
    if (settings.senderEmail) {
      mail.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ses:SendEmail'],
          resources: [this.formatArn({ service: 'ses', resource: 'identity', resourceName: '*' })],
          conditions: { StringEquals: { 'ses:FromAddress': settings.senderEmail } },
        }),
      );
    }
    const useMail = (fn: NodejsFunction) => {
      fn.addEnvironment('MAIL_FUNCTION', mail.functionName);
      mail.grantInvoke(fn);
    };

    const checkout = createFunction('Checkout', 'checkout', shopEnv);
    useDatabase(checkout, 'ec_checkout');
    useShop(checkout);

    const action = createFunction('Action', 'action', shopEnv);
    useDatabase(action, 'ec_action');
    useShop(action);
    useMail(action);

    const eventFailures = new sqs.Queue(this, 'EventFailures', {
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });
    const eventsFn = createFunction('Events', 'events', shopEnv, {
      retryAttempts: 2,
      onFailure: new SqsDestination(eventFailures),
    });
    useDatabase(eventsFn, 'ec_events');
    useShop(eventsFn);
    useMail(eventsFn);

    const cleanup = createFunction('Cleanup', 'cleanup', shopEnv, { timeout: Duration.minutes(5) });
    useDatabase(cleanup, 'ec_cleanup');
    useShop(cleanup);
    useMail(cleanup);

    new events.Rule(this, 'CleanupSchedule', {
      schedule: events.Schedule.rate(Duration.minutes(10)),
      targets: [new targets.LambdaFunction(cleanup)],
    });
    new events.Rule(this, 'MailSchedule', {
      schedule: events.Schedule.rate(Duration.minutes(5)),
      targets: [new targets.LambdaFunction(mail)],
    });

    // ---- Stripe events ----------------------------------------------------
    if (settings.stripeEventSourceName) {
      const bus = new events.CfnEventBus(this, 'StripeBus', {
        name: settings.stripeEventSourceName,
        eventSourceName: settings.stripeEventSourceName,
      });
      const rule = new events.Rule(this, 'StripeRule', {
        eventBus: events.EventBus.fromEventBusName(this, 'StripeBusRef', bus.attrName),
        eventPattern: { detail: { type: STRIPE_EVENT_TYPES } },
        targets: [
          new targets.LambdaFunction(eventsFn, {
            // Only identifiers pass: the event payload contains personal data.
            event: events.RuleTargetInput.fromObject({
              id: events.EventField.fromPath('$.detail.id'),
              type: events.EventField.fromPath('$.detail.type'),
              objectId: events.EventField.fromPath('$.detail.data.object.id'),
            }),
          }),
        ],
      });
      rule.node.addDependency(bus);
    }

    // ---- edge -------------------------------------------------------------
    const webAcl = this.webAcl(name, settings, removalPolicy);
    const headers = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      responseHeadersPolicyName: `${name}-security`,
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy:
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
            "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
          override: true,
        },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        // Keeps order links out of Referer headers.
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
      },
    });
    const apiBehavior = (fn: NodejsFunction): cloudfront.BehaviorOptions => ({
      origin: origins.FunctionUrlOrigin.withOriginAccessControl(
        fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM }),
      ),
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      responseHeadersPolicy: headers,
    });
    const siteOrigin = origins.S3BucketOrigin.withOriginAccessControl(siteBucket);
    // Answered at the edge so that syncing the storefront cannot remove it. WAF runs before this function.
    const challengePage = new cloudfront.Function(this, 'ChallengePage', {
      functionName: `${name}-challenge-page`,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`function handler() {
  return {
    statusCode: 200,
    statusDescription: 'OK',
    headers: { 'content-type': { value: 'text/html; charset=utf-8' }, 'cache-control': { value: 'no-store' } },
    body: '<!doctype html><title>waf-ok</title>',
  };
}`),
    });
    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: name,
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      webAclId: webAcl.attrArn,
      defaultBehavior: {
        origin: siteOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: headers,
        cachePolicy: new cloudfront.CachePolicy(this, 'SiteCache', {
          cachePolicyName: `${name}-site`,
          minTtl: Duration.seconds(0),
          defaultTtl: Duration.minutes(5),
          maxTtl: Duration.days(1),
          enableAcceptEncodingGzip: true,
          enableAcceptEncodingBrotli: true,
        }),
      },
      additionalBehaviors: {
        '/api/checkout': apiBehavior(checkout),
        '/api/action/*': apiBehavior(action),
        '/waf/*': {
          origin: siteOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          functionAssociations: [{ function: challengePage, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        },
      },
    });

    new ssm.StringParameter(this, 'SiteUrlParameter', {
      parameterName: siteUrlParameter,
      stringValue: settings.siteUrl || `https://${distribution.distributionDomainName}`,
    });

    // ---- admin ------------------------------------------------------------
    const adminCatalog = createFunction('AdminCatalog', 'admin-catalog', { ...shopEnv, SITE_BUCKET: siteBucket.bucketName });
    useDatabase(adminCatalog, 'ec_admin');
    siteBucket.grantPut(adminCatalog, 'data/*');

    const adminOrder = createFunction('AdminOrder', 'admin-order', shopEnv, { timeout: Duration.minutes(1) });
    useDatabase(adminOrder, 'ec_admin');
    useShop(adminOrder);
    useMail(adminOrder);

    const adminShipping = createFunction(
      'AdminShipping',
      'admin-shipping',
      { ...shopEnv, SHIPPING_BUCKET: shippingBucket.bucketName },
      { timeout: Duration.minutes(5) },
    );
    useDatabase(adminShipping, 'ec_admin');
    useShop(adminShipping);
    useMail(adminShipping);
    shippingBucket.grantPut(adminShipping, 'exports/*');
    shippingBucket.grantRead(adminShipping, 'imports/*');
    shippingBucket.grantDelete(adminShipping, 'imports/*');

    const adminQuery = createFunction('AdminQuery', 'admin-query', {});
    useDatabase(adminQuery, 'ec_reader');

    const adminSetup = createFunction(
      'AdminSetup',
      'admin-setup',
      { DB_HOST: cluster.attrEndpoint },
      { timeout: Duration.minutes(5) },
    );
    adminSetup.addEnvironment('ROLE_ARNS', this.toJsonString(roleArns));
    adminSetup.addToRolePolicy(
      new iam.PolicyStatement({ actions: ['dsql:DbConnectAdmin'], resources: [cluster.attrResourceArn] }),
    );

    // ---- roles for operators ---------------------------------------------
    const describeStack = new iam.PolicyStatement({
      actions: ['cloudformation:DescribeStacks'],
      resources: [this.formatArn({ service: 'cloudformation', resource: 'stack', resourceName: `${this.stackName}/*` })],
    });

    // Daily operation by the AI: no access to shipping files, secrets or the database.
    const ops = new iam.Role(this, 'OpsRole', {
      roleName: `${name}-ops`,
      assumedBy: new iam.AccountRootPrincipal(),
    });
    for (const fn of [adminQuery, adminCatalog, adminOrder, adminShipping]) fn.grantInvoke(ops);
    siteBucket.grantReadWrite(ops);
    distribution.grantCreateInvalidation(ops);
    ops.addToPolicy(describeStack);
    // WAF counts for incident checks; raw WAF logs hold visitor IPs and attacker-written text.
    ops.addToPolicy(new iam.PolicyStatement({ actions: ['cloudwatch:GetMetricStatistics'], resources: ['*'] }));

    // Handled by a person: the only role that reads exported addresses.
    const requireMfa = prod || settings.shipperRequiresMfa;
    const shipper = new iam.Role(this, 'ShipperRole', {
      roleName: `${name}-shipper`,
      assumedBy: requireMfa
        ? new iam.PrincipalWithConditions(new iam.AccountRootPrincipal(), {
            Bool: { 'aws:MultiFactorAuthPresent': 'true' },
          })
        : new iam.AccountRootPrincipal(),
    });
    shippingBucket.grantRead(shipper, 'exports/*');
    shippingBucket.grantPut(shipper, 'imports/*');
    shipper.addToPolicy(describeStack);
    // Also stops account administrators (and an agent holding their keys) from reading addresses directly.
    shippingBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:GetObject', 's3:GetObjectVersion'],
        resources: [shippingBucket.arnForObjects('exports/*')],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': shipper.roleArn } },
      }),
    );

    const outputs: Record<string, string> = {
      SiteUrl: `https://${distribution.distributionDomainName}`,
      DistributionId: distribution.distributionId,
      SiteBucket: siteBucket.bucketName,
      ShippingBucket: shippingBucket.bucketName,
      DbClusterId: cluster.attrIdentifier,
      StripeSecretArn: stripeSecret.secretArn,
      EventFailureQueueUrl: eventFailures.queueUrl,
      OpsRoleArn: ops.roleArn,
      ShipperRoleArn: shipper.roleArn,
    };
    for (const [key, value] of Object.entries(outputs)) new CfnOutput(this, key, { value });
  }

  private webAcl(name: string, settings: Settings, removalPolicy: RemovalPolicy): wafv2.CfnWebACL {
    const visibility = (metricName: string) => ({
      cloudWatchMetricsEnabled: true,
      sampledRequestsEnabled: false,
      metricName,
    });
    const managed = (priority: number, group: string): wafv2.CfnWebACL.RuleProperty => ({
      name: group,
      priority,
      overrideAction: { none: {} },
      statement: { managedRuleGroupStatement: { vendorName: 'AWS', name: group } },
      visibilityConfig: visibility(group),
    });
    const path = (value: string, constraint: 'EXACTLY' | 'STARTS_WITH'): wafv2.CfnWebACL.StatementProperty => ({
      byteMatchStatement: {
        searchString: value,
        positionalConstraint: constraint,
        fieldToMatch: { uriPath: {} },
        textTransformations: [{ priority: 0, type: 'NONE' }],
      },
    });
    const rules: wafv2.CfnWebACL.RuleProperty[] = [
      managed(0, 'AWSManagedRulesAmazonIpReputationList'),
      managed(1, 'AWSManagedRulesCommonRuleSet'),
      managed(2, 'AWSManagedRulesKnownBadInputsRuleSet'),
      {
        name: 'ApiRateLimit',
        priority: 3,
        action: { block: {} },
        statement: {
          rateBasedStatement: {
            aggregateKeyType: 'IP',
            limit: settings.apiRateLimit,
            evaluationWindowSec: 300,
            scopeDownStatement: path('/api/', 'STARTS_WITH'),
          },
        },
        visibilityConfig: visibility('ApiRateLimit'),
      },
    ];
    if (settings.wafChallenge) {
      // The API requires a browser token. It is earned on a dedicated page because the strict CSP of the
      // other pages would also apply to the challenge page and block its scripts.
      rules.push({
        name: 'BrowserChallenge',
        priority: 4,
        action: { challenge: {} },
        challengeConfig: { immunityTimeProperty: { immunityTime: 3600 } },
        statement: {
          orStatement: { statements: [path('/waf/challenge.html', 'EXACTLY'), path('/api/', 'STARTS_WITH')] },
        },
        visibilityConfig: visibility('BrowserChallenge'),
      });
    }
    const acl = new wafv2.CfnWebACL(this, 'WebAcl', {
      name,
      scope: 'CLOUDFRONT',
      defaultAction: { allow: {} },
      visibilityConfig: visibility(name),
      rules,
    });

    const logGroupName = `aws-waf-logs-${name}`;
    const logGroup = new logs.LogGroup(this, 'WafLogs', {
      logGroupName,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy,
    });
    const logging = new wafv2.CfnLoggingConfiguration(this, 'WafLogging', {
      resourceArn: acl.attrArn,
      logDestinationConfigs: [
        this.formatArn({
          service: 'logs',
          resource: 'log-group',
          resourceName: logGroupName,
          arnFormat: ArnFormat.COLON_RESOURCE_NAME,
        }),
      ],
      redactedFields: [
        { singleHeader: { Name: 'authorization' } },
        { singleHeader: { Name: 'cookie' } },
        { singleHeader: { Name: 'user-agent' } },
        { singleHeader: { Name: 'referer' } },
        { queryString: {} },
      ],
      // Only rejected requests are logged, to keep visitor IP addresses to a minimum.
      loggingFilter: {
        DefaultBehavior: 'DROP',
        Filters: [
          {
            Behavior: 'KEEP',
            Requirement: 'MEETS_ANY',
            Conditions: [{ ActionCondition: { Action: 'BLOCK' } }],
          },
        ],
      },
    });
    logging.node.addDependency(logGroup);
    return acl;
  }
}
