---
name: ec-setup
description: Set up, deploy, update, go live or remove a secure-ec-harness shop (AWS CDK and Stripe). 初期設定、デプロイ、本番化、削除。
---

# Set up and deploy

All resources are in `us-east-1` and prefixed `sec-ec-<stage>`. `deploy` and `destroy` need the user's approval every time.

If the current directory is not a shop project (no `cdk/stack.ts`), clone it first and enter the directory:

```bash
git clone https://github.com/okamoto53515606/secure-ec-harness.git
cd secure-ec-harness
```

## Prerequisites (the user provides these)

- Node.js 22 or later and AWS credentials allowed to deploy. The account must be CDK bootstrapped: `npx cdk bootstrap aws://<account>/us-east-1`.
- A Stripe **sandbox** secret key in `.env` as `STRIPE_SECRET_KEY`. Never read or print it.
- A mailbox for SES. Optional in `.env`: `SES_SENDER_EMAIL`, `TEST_RECIPIENT_EMAIL` (needed while SES is in the sandbox).

## First deployment

```bash
npm ci
npm test
npm run stripe:setup -- --stage dev   # creates the Stripe -> EventBridge destination
npm run deploy -- --stage dev         # CDK, PITR, sandbox key, database schema, SES identities
```

`stripe:setup` writes `config/<stage>.json`. Adjust `shopName`, `senderEmail`, `returnDays`, `cancelDays`, order limits, `apiRateLimit` and `siteUrl` (custom domain) there, then deploy again. Without `senderEmail`, mail stays queued.

SES sends a verification link to each new address; the user must open it.

Then register products and shipping rates (skill `ec-catalog-stock`) and build the storefront (skill `ec-storefront`).

## Verify

```bash
npm run admin -- setup status
```

`setup status` and the deploy commands use the deploy credentials, not `shop-ops`.

To try a sandbox order by hand: build the storefront (`ec-storefront`), register a product and a shipping rate (`ec-catalog-stock`), open `SiteUrl` and pay with Stripe test card `4242 4242 4242 4242`, any future expiry and any CVC. In the SES sandbox the buyer's address must be verified; use `TEST_RECIPIENT_EMAIL` or the mailbox simulator `success@simulator.amazonses.com`.

For an end-to-end check, deploy a separate throwaway stage (`--stage e2e`, both commands above) and run `npx playwright install chromium && npx tsx test/e2e/order.e2e.ts --stage e2e`. It places real sandbox orders, installs a test storefront and refuses a stage that already has one. Destroy the stage afterwards. Never for prod.

## Operator accounts

Daily operation must not use deploy credentials. A person adds these profiles to **their own** `~/.aws/config` (role ARNs are stack outputs):

```ini
[profile shop-ops]
role_arn = <OpsRoleArn>
source_profile = <their profile>
region = us-east-1

[profile shop-shipper]
role_arn = <ShipperRoleArn>
source_profile = <their profile>
mfa_serial = arn:aws:iam::<account>:mfa/<device name>
region = us-east-1
```

The `shipper` role requires MFA, and only it can read shipping files.

The separation works only if the agent cannot use the person's credentials. Run the agent as **a separate OS user or container** that has no source profile, only temporary ops credentials under the profile name `shop-ops`. The person obtains them with `aws configure export-credentials --profile shop-ops --format env` and stores them for the agent (`aws configure set ... --profile shop-ops` inside the agent's environment); they expire after an hour. Never give the agent the `shop-shipper` profile or access to the person's home directory.

While an agent holds deploy credentials it could change these protections. Provide them only for a deployment session and remove them afterwards.

## Go live (checklist; a person confirms each item)

1. Deploy a `prod` stage: `npm run stripe:setup -- --stage prod` and `npm run deploy -- --stage prod`. Production turns on deletion protection.
2. **A person** runs `stripe:setup` for `prod` with a live key supplied as an environment variable, and registers a Stripe *restricted* live key directly in the Secrets Manager secret (`StripeSecretArn`). Never put live keys in `.env`. Permissions of the restricted key: Checkout Sessions write, PaymentIntents write, Refunds write, Disputes read.
3. Stripe account: two-factor authentication, Radar, business name and public details.
4. SES: production access, a verified domain with SPF, DKIM and DMARC.
5. Legal pages published (skill `ec-storefront`); a tax adviser has confirmed how order records are kept.
6. Remove `.env` from the operator's machine.

## Remove a non-production stage

`npm run destroy -- --stage dev` deletes the stack and the Stripe destination. SES identities and a CDK helper log group (`...CustomS3AutoDeleteObjects...`) are not managed by the stack. A deleted DSQL cluster with point-in-time recovery remains recoverable for its recovery period; a KMS key may also remain pending deletion. Check ownership before removing any retained resources.
