# secure-ec-harness

[日本語](./README.ja.md)

[![npm](https://img.shields.io/npm/v/dsh-secure-ec-harness.svg)](https://www.npmjs.com/package/dsh-secure-ec-harness)
[![npm downloads](https://img.shields.io/npm/dw/dsh-secure-ec-harness.svg)](https://www.npmjs.com/package/dsh-secure-ec-harness)
[![CI](https://github.com/okamoto53515606/secure-ec-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/okamoto53515606/secure-ec-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a.svg)](#quick-start)
[![DeepSeek Harness plugin](https://img.shields.io/badge/dsh%20plugin-0.3.x-4d6bfe.svg)](#deepseek-harness-dsh)

A guest-checkout e-commerce template with **no admin panel**: an AI agent operates the shop through skills, and customer personal data is **minimized by design** — the database has no column for it. AWS CDK infrastructure, Lambda functions and agent skills; payments by Stripe Checkout.

Install as a DeepSeek Harness plugin: `dsh plugin --profile headless add dsh-secure-ec-harness` (or from GitHub: `dsh plugin --profile headless add github:okamoto53515606/secure-ec-harness`).

<img src="docs/screenshot/test_site.png" width="420" alt="Storefront built by the agent (test deployment, dummy data)">

*The storefront the agent builds from the `ec-storefront` skill. Test deployment with dummy data; Japanese and English.*

> [!WARNING]
> Early version, provided without warranty. It handles real money and personal data: review it, test it in a sandbox and get legal and tax advice before selling. DeepSeek Harness itself is a developer preview that states it is not production ready. This project is not affiliated with DeepSeek, Stripe or AWS.

## What you get

- Static storefront on S3 behind CloudFront and AWS WAF. The template ships no design; the agent builds it.
- `POST /api/checkout`, cancel and return links by mail, Japanese and English, JPY and USD.
- Stripe collects customer and payment details. Shipping exports temporarily contain names and addresses; SES processes recipient addresses, and WAF logs contain IP addresses.
- Orders are physically deleted 30 days after they are closed; anonymous daily sales are kept.
- Admin operations are IAM-only Lambda functions. The agent reads through read-only SQL views and writes through fixed commands.
- Skills for setup, storefront, products and stock, orders and returns, shipping, marketing and incidents.

## What it deliberately does not do

Accounts, order history, points, reviews, subscriptions, deferred or bank payments, partial cancellation or refund, exchanges, digital goods, multiple warehouses, per-person marketing, an admin UI, and sales to the EU, EEA or UK (their withdrawal rules are not implemented).

## How it compares

| | secure-ec-harness | Medusa | Saleor | Shopify Headless |
|---|---|---|---|---|
| Who runs it | AI agent (skills, `--dry-run` approvals) | admin dashboard | dashboard | Shopify admin |
| Admin UI | none | bundled | bundled | hosted |
| Runs in | your AWS account (`npm run deploy`) | your infrastructure | your infrastructure or Saleor Cloud | Shopify SaaS |
| Personal data in your database | no column for it; the shipping CSV is short-lived and MFA-gated | customer records | customer records | held by Shopify |
| Payments | Stripe Checkout (your Stripe account) | pluggable | pluggable | Shopify Payments |
| License | MIT | MIT (Enterprise Edition parts excluded) | BSD-3-Clause | proprietary SaaS |
| Stack | Node 22+, AWS CDK, Lambda, Aurora DSQL, S3 + CloudFront | Node / TypeScript | Python | TypeScript (Hydrogen) |

As of December 2026; check each project for the current facts. This template is deliberately small — one guest-checkout shop, Japanese and English, JPY and USD. If you need accounts, an admin UI or multi-warehouse stock, use one of the others.

## Architecture

```text
Browser ─ CloudFront + WAF ─┬─ S3 (static storefront)
   │                        └─ Lambda Function URL (OAC) ── Aurora DSQL
   └─ Stripe Checkout ── EventBridge ── Lambda ── DSQL / SES
AI agent ── IAM lambda:InvokeFunction ── admin Lambdas
```

Details: [docs/BLUEPRINT.md](./docs/BLUEPRINT.md) (English).

## Quick start

Requirements: Node.js 22+, an AWS account bootstrapped for CDK in `us-east-1` with credentials allowed to deploy, a Stripe sandbox secret key, and DeepSeek Harness 0.3.x (`>=0.3.0-rc.5`) if using the dsh plugin.

```bash
git clone https://github.com/okamoto53515606/secure-ec-harness.git
cd secure-ec-harness
npm ci && npm test
# Create .env yourself; use a sandbox key only.
printf 'STRIPE_SECRET_KEY=sk_test_...\n' > .env
npm run stripe:setup        # creates the Stripe -> EventBridge destination
npm run deploy              # CDK, PITR, sandbox key, schema, SES identities
```

`.env` (never commit it):

| Variable | Used by |
|---|---|
| `STRIPE_SECRET_KEY` | `stripe:setup`, `deploy` (sandbox key only; copied to Secrets Manager) |
| `SES_SENDER_EMAIL` | `deploy`: used as `senderEmail` when `config/dev.json` is empty |
| `TEST_RECIPIENT_EMAIL` | `deploy`: a second address to verify in SES while in the sandbox |

Set `shopName` and `senderEmail` (in `config/dev.json`, or `SES_SENDER_EMAIL` in `.env`) and run `npm run deploy` again to send mail. `deploy` creates an SES identity for each address and SES sends a verification link; open the links. In the SES sandbox, mail is delivered only to verified addresses; to try an order without a real mailbox, use the SES mailbox simulator address `success@simulator.amazonses.com` as the buyer's address in Stripe Checkout. Application email delivery has not yet been verified in a development account.

`npm run admin -- setup status` (with deploy credentials) shows the deployed state.

Daily operations by the agent use the `shop-ops` profile, not deploy credentials: a person creates the `shop-ops` and `shop-shipper` profiles from the `OpsRoleArn` and `ShipperRoleArn` stack outputs, as described in [`skills/ec-setup/SKILL.md`](./skills/ec-setup/SKILL.md) ("Operator accounts"). Then open the folder in your agent and ask, for example, "build the storefront", "add a product", or "what needs shipping?".

Costs: AWS WAF, KMS and Secrets Manager have small fixed monthly charges even without traffic.

## Quick start (test site)

A complete sandbox walkthrough from an empty shop to shipping, including the email links. The screenshots come from a test deployment with dummy data.

Prerequisites: finish [Quick start](#quick-start), open the SES verification link sent to `senderEmail`, and create the `shop-ops` and `shop-shipper` profiles ([ec-setup skill](./skills/ec-setup/SKILL.md), "Operator accounts"). The agent uses `shop-ops`; a person runs the `shop-shipper` commands with MFA.

### 1. Register a product, stock and a shipping rate

Use the `ec-catalog-stock` skill through `shop-ops`. Show a `--dry-run` first and get approval before changing prices or shipping rates. Descriptions cannot contain newlines.

```bash
npm run admin -- catalog upsertProduct '{"sku":"TEE-BLK","nameJa":"黒Tシャツ","nameEn":"Black T-shirt","descriptionJa":"","descriptionEn":"","priceJpy":3000,"priceUsd":2500,"active":true}' --profile shop-ops
npm run admin -- catalog adjustStock '{"sku":"TEE-BLK","onHand":10}' --profile shop-ops
npm run admin -- catalog setShippingRate '{"country":"JP","currency":"jpy","amount":500}' --profile shop-ops
npm run admin -- catalog publishCatalog '{}' --profile shop-ops
```

### 2. Build and publish the storefront

Ask the agent to build the storefront (`ec-storefront` skill). It writes plain static files in `site/` (no inline scripts or external resources because of the CSP `default-src 'self'`), then publishes them and invalidates CloudFront:

```bash
BUCKET=$(aws cloudformation describe-stacks --stack-name sec-ec-dev --region us-east-1 --profile shop-ops \
  --query "Stacks[0].Outputs[?OutputKey=='SiteBucket'].OutputValue" --output text)
aws s3 sync site/ "s3://$BUCKET/" --delete --exclude "data/*" --profile shop-ops --region us-east-1
aws cloudfront create-invalidation --distribution-id <DistributionId> --paths '/*' --profile shop-ops --region us-east-1
```

![Test storefront](docs/screenshot/test_site.png)

### 3. Place a sandbox order

Open `SiteUrl`, choose a quantity and destination, and press the Stripe button. Pay with test card `4242 4242 4242 4242`, any future expiry and any CVC.

- To receive the order email in a real inbox, enter an **SES-verified** address as the buyer's email (in the SES sandbox only verified addresses receive mail).
- To test without a mailbox, use `success@simulator.amazonses.com`.
- Stripe Checkout may show an hCaptcha check after repeated test orders; a person can complete it in the browser.

![Agent operating the storefront and Stripe Checkout](docs/screenshot/working.png)

Check the order and the mail outbox. The confirmation email contains the cancel link and its expiry:

```bash
npm run admin -- query sql '{"sql":"SELECT order_no, status, total, currency, paid_at FROM reporting.orders ORDER BY created_at DESC LIMIT 5"}' --profile shop-ops
npm run admin -- query sql '{"sql":"SELECT order_no, type, attempts, sent_at FROM reporting.mail_status ORDER BY created_at DESC LIMIT 5"}' --profile shop-ops
```

![Order confirmation email with the cancel link](docs/screenshot/mail1.png)

### 4. Cancel from the email link

Opening the link only shows the order. Nothing changes until the button is pressed (`action.html`). Show the screen and get the person's approval before pressing, because cancelling refunds the payment.

| Before (paid) | After (cancelled) |
|---|---|
| ![Cancel page before confirming](docs/screenshot/cancel1.png) | ![Cancel page after confirming](docs/screenshot/cancel2.png) |

After cancelling, the order is `cancelled` with `refunded_at` set, the stock is restored, the cancellation email is sent, and `audit_log` records actor `customer`. In the Stripe Dashboard the test payment is shown as refunded:

```sql
SELECT order_no, status, refunded_at FROM reporting.orders ORDER BY created_at DESC LIMIT 5
SELECT sku, on_hand, reserved, available FROM reporting.inventory
```

![Stripe Dashboard: refunded and succeeded test payments](docs/screenshot/stripe_sandbox.png)

![Cancellation email](docs/screenshot/mail2.png)

### 5. Ship an order

1. The agent creates the shipping export. All `paid` orders (up to 200) move to `preparing` and can no longer be cancelled; the result contains the S3 key:

```bash
npm run admin -- shipping export '{}' --dry-run --profile shop-ops
npm run admin -- shipping export '{}' --profile shop-ops
```

2. **A person** downloads the CSV with the MFA-protected `shipper` role. The agent never downloads or opens it. Delete the local copy after use.

```bash
npm run shipping -- download exports/<file>.csv --profile shop-shipper
```

The file is saved under `~/sec-ec-shipping/`.

![Downloading the shipping CSV with MFA](docs/screenshot/download.png)

![Downloaded shipping CSV](docs/screenshot/csv_file.png)

![Shipping CSV contents (test data)](docs/screenshot/csv_data.png)

3. **A person** creates `results.csv` with exactly these three columns and uploads it. The upload reads the path from the current directory, so pass the full path when the file is in `~/sec-ec-shipping/`:

```text
order_no,carrier,tracking_number
SE-XXXXXXXXXXXX,Yamato,1234-5678-9012
```

```bash
npm run shipping -- upload ~/sec-ec-shipping/results.csv --profile shop-shipper
```

![Uploading the results CSV](docs/screenshot/shipping_results.png)

4. The agent imports the results. Orders become `shipped` and the customer receives the tracking number and a return link; `errors` lists bad rows to fix.

```bash
npm run admin -- shipping importResults '{"key":"imports/results.csv"}' --dry-run --profile shop-ops
npm run admin -- shipping importResults '{"key":"imports/results.csv"}' --profile shop-ops
```

### 6. Remove the test stage

```bash
npm run destroy -- --stage dev --profile sec-ec-setup
```

SES identities and a CDK helper log group are not managed by the stack; see [ec-setup skill](./skills/ec-setup/SKILL.md) ("Remove a non-production stage").

## AWS account and IAM

All resources are created in `us-east-1` with the `sec-ec-<stage>` prefix. Two credential sets are used; do not mix them.

| Who | What to prepare |
|---|---|
| Person setting up | Admin AWS credentials for the one-time CDK bootstrap, and a setup-only IAM user (or role) for `stripe:setup`, `deploy`, `destroy` and `admin -- setup status`. Disable or delete it after setup; **never give it to an agent** |
| Agent (daily operations) | No IAM user of its own. It assumes `sec-ec-<stage>-ops` with temporary credentials under the `shop-ops` profile |
| Person handling shipments | Their own IAM user with `sts:AssumeRole` for the `ops` and `shipper` roles, plus an MFA device; profile `shop-shipper` |

The setup user needs permission to deploy the stack (CloudFormation, IAM including `iam:PassRole` for the roles CDK creates, Lambda, S3, CloudFront, WAFv2, DSQL, EventBridge, SES, Secrets Manager, KMS, SQS, SSM and CloudWatch Logs). The simplest choice is an IAM user with `AdministratorAccess` used only during setup. A narrower user needs `sts:AssumeRole` on the CDK bootstrap roles and the API calls the scripts make directly: `sts:GetCallerIdentity`, `cloudformation:DescribeStacks`, `secretsmanager:GetSecretValue`, `secretsmanager:PutSecretValue`, `sesv2:GetEmailIdentity`, `sesv2:CreateEmailIdentity`, `dsql:UpdateCluster`, `lambda:InvokeFunction` on `sec-ec-<stage>-admin-setup`, and HTTPS access to the Stripe API.

The only identity a person has to create by hand is that setup one: `npm run deploy` creates the `sec-ec-<stage>-ops` and `sec-ec-<stage>-shipper` roles (and the Lambda roles) itself. With the setup credentials an agent can run `npx cdk bootstrap` and `npm run deploy`; a person still registers an MFA device for `shop-shipper`. If the person uses the `AdministratorAccess` user, it can already assume both roles and the policy below is not needed; add it only for a narrower user.

The daily IAM policy for the person's user is only this (add an MFA device for `shop-shipper`):

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "sts:AssumeRole",
    "Resource": [
      "arn:aws:iam::<account>:role/sec-ec-dev-ops",
      "arn:aws:iam::<account>:role/sec-ec-dev-shipper"
    ]
  }]
}
```

The roles trust the account root, so this policy and MFA are what limits who can assume them. Create the profiles as described in [`skills/ec-setup/SKILL.md`](./skills/ec-setup/SKILL.md) ("Operator accounts"), then open the folder in your agent.

## Agents

Skills live in `skills/` as plain Markdown; `AGENTS.md` holds the rules for every agent. No plugin is needed outside DeepSeek Harness.

### DeepSeek Harness (dsh)

Requirements: dsh 0.3.x (the plugin declares `engines.dsh: ">=0.3.0-rc.5 <0.4.0"`, so 0.4 pre-releases are rejected), Node.js 24.22.3+ (or 26.13.1+), which dsh 0.3.0-rc.5 requires, and `pnpm` (the `dsh plugin` command forwards to pnpm).

```bash
npm install -g @deepseek-ai/dsh@0.3.0-rc.5      # or pnpm add -g @deepseek-ai/dsh@0.3.0-rc.5
dsh plugin --profile headless add github:okamoto53515606/secure-ec-harness
```

Or install the published npm package (`dsh-secure-ec-harness`):

```bash
dsh plugin --profile headless add dsh-secure-ec-harness
```

Configure a model: set `DEEPSEEK_API_KEY`, or save an API key in dsh's settings (`Settings -> Models`); see the [DeepSeek Harness repository](https://github.com/deepseek-ai/deepseek-harness). Then start dsh in the cloned shop folder:

```bash
cd secure-ec-harness
dsh --profile headless "what needs shipping?"
```

The plugin registers the skills under provider name `secure-ec`, and the skills run `npm run admin` inside that folder. It installs from GitHub or npm (`dsh-secure-ec-harness`) into the `headless` profile (verified with dsh 0.3.0-rc.5); after installation the profile's `package.json` lists `dsh-secure-ec-harness`.

### Other harnesses

| Harness | How to start |
|---|---|
| VS Code (GitHub Copilot) | Open the cloned folder. It reads `AGENTS.md` and loads skills from `.agents/skills` |
| Claude Code | Open the cloned folder; it loads skills from `.claude/skills`. Ask it to follow `AGENTS.md` too |
| Agents that read `AGENTS.md` (for example Codex) | Open the cloned folder; point the agent at `skills/<name>/SKILL.md` if it does not load `.agents/skills` itself |
| Any other agent | Open the cloned folder and ask it to read `AGENTS.md` and the relevant `skills/<name>/SKILL.md` |

Every admin command uses `--profile shop-ops` and supports `--dry-run`; the approval rules are in `AGENTS.md`. If your harness has no approval prompts, check dry-run output and approvals yourself.

## Stripe: sandbox first, then live

- Start with Stripe test mode. `.env` holds only a sandbox key (`sk_test_...`); `deploy` copies a sandbox key to Secrets Manager for non-production stages and never a live key. `stripe:setup` creates the EventBridge event destination in the mode of the key it is given.
- In the sandbox, try the whole flow: an order with test card `4242 4242 4242 4242`, a cancellation (refund), shipment and a return, and the links in the mail. Refunds are dry runs unless `--apply` is given; approve them as you would in production.
- Stripe test and live are separate environments: a destination created with a sandbox key does not exist in live mode. To go live, a person runs `stripe:setup` for `prod` with a live key supplied as an environment variable (it takes precedence over `.env`), then `npm run deploy -- --stage prod`. The `prod` stage enables deletion protection, retains resources on removal and needs human approval.
- Never put a live key in `.env`. A person registers a Stripe **restricted** live key (Checkout Sessions write, PaymentIntents write, Refunds write, Disputes read) directly in the `StripeSecretArn` secret; the AI never sees the key.
- In the Stripe Dashboard, enable two-factor authentication, review Radar rules and complete the business details before taking live payments.
- The live shop is a separate `prod` stage with its own database and config: register products and shipping rates again, publish the storefront, and verify the SES domain (SPF, DKIM, DMARC).
- The full checklist is in [`skills/ec-setup/SKILL.md`](./skills/ec-setup/SKILL.md) ("Go live"), including removing `.env` from the operator's machine.

## Security model

| Boundary | Enforced by |
|---|---|
| Public API | WAF (managed rules, rate limit, browser challenge), IAM-authenticated Function URLs, server-side prices |
| Personal data | Minimized; Stripe event payloads are stripped before Lambda, and admin functions do not return shipping addresses |
| AI access | `sec-ec-<stage>-ops` role: admin functions and site files only |
| Shipping addresses | KMS bucket, one-day expiry, bucket policy allowing reads only to the MFA-protected `shipper` role used by a person |

Important limits:

- The role separation works only if the agent runs as a separate OS user or container with **only temporary ops credentials** and no live keys. Account administrators can change the policies.
- "Ask before refunding" is enforced by the agent harness and dry runs, not by AWS.
- Text sent to your model provider includes product and order data (no personal data).

Report vulnerabilities as described in [SECURITY.md](./SECURITY.md).

## Your legal duties

Publishing the required legal pages, privacy policy (including processing in the United States), keeping order records for the statutory period, tax and export rules are the shop owner's responsibility.

## Development

```bash
npm run typecheck
npm test                                  # domain tests on embedded Postgres, CDK assertions
npx playwright install chromium
npx tsx test/e2e/order.e2e.ts --stage e2e # needs a separate deployed stage without a storefront (see ec-setup skill)
npm run destroy                           # remove the dev stage
```

## License

[MIT](./LICENSE)
