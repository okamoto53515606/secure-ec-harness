# secure-ec-harness

[日本語](./README.ja.md)

A guest-checkout e-commerce template designed to **minimize retention of customer personal data** and be **operated by an AI agent instead of an admin panel**. AWS CDK infrastructure, Lambda functions and agent skills; payments by Stripe Checkout.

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

## Architecture

```text
Browser ─ CloudFront + WAF ─┬─ S3 (static storefront)
   │                        └─ Lambda Function URL (OAC) ── Aurora DSQL
   └─ Stripe Checkout ── EventBridge ── Lambda ── DSQL / SES
AI agent ── IAM lambda:InvokeFunction ── admin Lambdas
```

Details: [docs/BLUEPRINT.md](./docs/BLUEPRINT.md) (English).

## Quick start

Requirements: Node.js 22+, an AWS account bootstrapped for CDK in `us-east-1`, a Stripe sandbox secret key, and DeepSeek Harness if using the dsh plugin.

```bash
git clone https://github.com/okamoto53515606/secure-ec-harness.git
cd secure-ec-harness
npm ci && npm test
# Add STRIPE_SECRET_KEY to .env yourself; use a sandbox key only.
npm run stripe:setup
npm run deploy
```

Set `senderEmail` and `shopName` in `config/dev.json` and deploy again to send mail. Verify the SES identity using the email link; application email delivery has not yet been verified. Then open the folder in your agent and ask, for example, "add a product", "what needs shipping?".

Costs: AWS WAF, KMS and Secrets Manager have small fixed monthly charges even without traffic.

### Agents

Skills live in `skills/` and are linked from `.agents/skills` and `.claude/skills`, so agents that read those folders find them in a clone. For DeepSeek Harness you can also install the package as a plugin:

```bash
dsh plugin --profile headless add github:okamoto53515606/secure-ec-harness
```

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
npx tsx test/e2e/order.e2e.ts             # deployed dev stage + Stripe sandbox
npm run destroy                           # remove the dev stage
```

## License

[MIT](./LICENSE)
