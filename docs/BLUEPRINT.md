# secure-ec-harness Blueprint (v1)

A serverless, guest-checkout e-commerce template operated by AI. See also [TODO](./TODO.md).

## 1. Principles, in priority order

1. **Minimize retention of personal information in the shop's AWS environment.** Use Stripe for long-term storage.
2. **Do not expose personal information or secrets to the LLM.**
3. **LLM-first operations.** Use skills and administrative Lambda functions instead of an admin UI.
4. **Keep the system minimal.** Omit features unless they are needed.

Minimizing retention does not remove the merchant's responsibility for data held by Stripe or the temporary data described below.

## 2. Scope

**Included:** physical goods, guest checkout, immediate Stripe capture for cards and wallets, Japanese and English, JPY and USD, and Japan plus selected countries outside the EU and UK.

**Excluded from v1:**

- Accounts, login, order history, points, favorites, and reviews.
- Convenience-store, bank-transfer and deferred payments; authorization followed by later capture; subscriptions.
- An administrative UI.
- Order edits, partial cancellations, partial returns, and exchanges.
- Digital goods, preorders, and multiple warehouses.
- Individual-level marketing, including newsletters and abandoned-cart messages.
- Sales to the EU and UK, and languages other than Japanese and English.
- A storefront design: an AI creates it using the skill; it is not included in the template.

## 3. Architecture

All regional resources use `us-east-1`.

```mermaid
flowchart LR
  B[Customer] --> CF[CloudFront + WAF]
  CF --> S3[(S3 static site)]
  CF -->|OAC| API[Public Lambda]
  API --> DB[(Aurora DSQL)]
  API --> ST[Stripe Checkout]
  B --> ST
  ST -->|Events| EB[EventBridge]
  EB --> EV[Event Lambda]
  EV --> DB
  EV --> M[Mail Lambda] --> SES[SES]
  H[AI harness] -->|IAM Invoke| AD[Admin Lambda]
  AD --> DB
  AD --> ST
```

- Implemented in TypeScript with AWS CDK and Node.js 24.
- Aurora DSQL connections use IAM authentication; no VPC is used.
- Resource names begin with `sec-ec-` to separate them from other systems in the same account.

## 4. Personal information

| Location | Data | Controls |
|---|---|---|
| Stripe | Name, address, email, phone, and order details | Long-term storage; two-factor authentication and restricted API keys |
| DSQL | No personal information intended | Delete order data 30 days after the transaction closes; seven-day PITR |
| SES | Recipient address during sending | Disable open and click tracking; document suppression-list handling |
| Shipping CSV in S3 | Name, address, and phone | KMS encryption and one-day lifecycle expiration; actual deletion may take longer. Only the `shipper` role can read exports |
| Logs | IP addresses in WAF logs | Do not log bodies, email addresses, or tokens; retain for 14 days |
| LLM | No personal information intended | Admin Lambda functions do not return personal information |

Do not provide customer free-text fields; return reasons are selected from codes. This reduces personal-information exposure and prompt-injection risk.

## 5. Orders and states

```mermaid
stateDiagram-v2
  [*] --> pending_payment: Create Checkout and reserve stock
  pending_payment --> [*]: Expire, release stock, and delete
  pending_payment --> paid: Payment completed
  paid --> cancelled: Customer within 10 days, or merchant
  paid --> preparing: Create shipping data
  preparing --> cancelled: Merchant only
  preparing --> shipped: Import shipment results
  shipped --> return_requested: Customer within deadline
  return_requested --> returned: Confirm return and refund
  return_requested --> shipped: Reject return
```

| State | Meaning | Action on transition |
|---|---|---|
| `pending_payment` | Awaiting payment | Checkout expires after approximately 30 minutes |
| `paid` | Order received | Send order email with cancellation link |
| `cancelled` | Cancelled before shipment | Full refund, restore stock, and send email |
| `preparing` | Preparing shipment | Customer cancellation is no longer available |
| `shipped` | Shipped | Send shipping email with return link and tracking number |
| `return_requested` | Return requested | Send return instructions |
| `returned` | Returned | Full refund and email; a person decides whether to restock |

- State transitions update only when the current state matches; retry concurrency conflicts.
- The default return deadline is 10 days after shipment and is configurable.
- **Transaction close date** `closed_at` is the cancellation date, refund date, or expiry of the return deadline. A rejected return moves back to `shipped`.
- Status, tracking details, and dates are also recorded in Stripe PaymentIntent metadata.
- Retain `sales_daily` aggregates without direct personal information for long-term analysis.

## 6. Data model

| Table | Main columns |
|---|---|
| `products` | sku, name_ja, name_en, price_jpy, price_usd, active |
| `inventory` | sku, on_hand, reserved |
| `shipping_rates` | country, currency, amount |
| `orders` | id, order_no, status, locale, currency, country, total, stripe_session_id, stripe_payment_intent_id, carrier, tracking_number, created_at, paid_at, shipped_at, closed_at |
| `order_items` | order_id, sku, qty, unit_price |
| `action_tokens` | token_hash, order_id, type, expires_at, used_at |
| `mail_outbox` | order_id, type, attempts, sent_at |
| `audit_log` | at, actor, action, order_no |
| `sales_daily` | date, sku, country, currency, qty, amount |

DSQL limits a transaction to 3,000 modified rows and one DDL statement. Delete in batches. Duplicate Stripe events are handled by conditional state transitions rather than an event-record table.

## 7. Public API

All endpoints use `POST`. The static site and API share an origin; CORS is not enabled.

| Path | Input | Output |
|---|---|---|
| `/api/checkout` | country, currency, locale, items[{sku, qty}], requestId | checkoutUrl |
| `/api/action/lookup` | token | type, orderNo, items, status, expiresAt |
| `/api/action/execute` | token, reasonCode | status |

- Prices and shipping fees are determined server-side. The customer selects the destination country first, and Checkout is restricted to that country.
- The client sends the request-body SHA-256 in `x-amz-content-sha256`, as required by OAC; this is not an abuse-prevention control.
- Action tokens are 256-bit random values placed after `#` in the URL. Only their hashes are stored in the database.
- Opening an email link only shows a confirmation screen; a button must be pressed to execute the action.

## 8. Admin Lambda interface

Functions are invoked only through IAM-authenticated `lambda:InvokeFunction`.

```jsonc
// request
{ "action": "cancel", "params": { "orderNo": "..." }, "dryRun": true, "requestId": "uuid" }
// response
{ "ok": true, "data": {}, "error": null } // error: { "code": "...", "message": "..." }
```

| Function | Actions | Notes |
|---|---|---|
| `admin-setup` | migrate, status | Create schema and database roles |
| `admin-query` | sql | Read-only role, `reporting` views only, row limit |
| `admin-catalog` | upsertProduct, adjustStock, setShippingRate, publishCatalog | Publish `catalog.json` |
| `admin-order` | cancel, confirmReturn, rejectReturn, resendMail | Actions involving refunds require human approval |
| `admin-shipping` | export, importResults | Return keys and counts, not personal information or URLs |

In v1, approval relies on harness prompts and `dryRun`.

**Shipping workflow:**

1. The AI runs `export`; orders move to `preparing` and a CSV is written to S3.
2. A person downloads it using their own permissions and the provided script.
3. A person uploads a results CSV containing only `order_no`, `carrier`, and `tracking_number`.
4. The AI runs `importResults`.

Neutralize spreadsheet formula injection in exported CSV cells.

## 9. Security controls

- **WAF:** AWS managed rules, IP reputation, `/api/*` rate limiting, and browser Challenge. After an API returns 202, the storefront opens `/waf/challenge.html` in a hidden iframe to obtain a token. That path omits CSP because CSP blocks the challenge page. Selected headers and the query string are redacted from blocked-request logs. Bot Control is optional.
- **Payments:** Checkout restricts payment methods with `allowed_payment_method_types: ['card']` for immediate capture.
- **Email:** Retry failures up to 10 times with exponential backoff; leave mail queued while the sender is not configured.
- **Fraud:** Stripe Radar, per-order quantity and amount limits, and `requestId` idempotency.
- **Events:** No public webhook. EventBridge's input transformer passes only IDs and event types to Lambda, which retrieves the object again from Stripe.
- **Secrets:** Store in Secrets Manager. A person registers restricted live keys directly; the AI must not have access to them.
- **Database:** Separate database roles by Lambda function.
- **Supply chain:** Minimize dependencies, pin the lockfile, and run `npm audit` and secret scanning in CI.

### IAM roles

| Role | User | Permissions |
|---|---|---|
| deploy | AI with human approval | CDK deployment |
| ops | AI for daily operations | Invoke admin Lambdas, update site, invalidate cache, and read WAF counts |
| shipper | Human with MFA | Download shipping CSVs and upload results |

The shipping bucket policy denies export reads to principals other than `shipper`, including administrators. Separation is effective only when the AI runs under a separate OS user or container with temporary ops credentials only. Do not expose raw WAF logs to the AI. Administrators can still change policies.

## 10. Skills

`skills/<name>/SKILL.md` is the primary format; `dsh/` provides a thin plugin wrapper.

| Skill | Purpose |
|---|---|
| `ec-setup` | Initial setup and deployment |
| `ec-db-schema` | Database definition and read-only SQL |
| `ec-storefront` | Create the storefront and legal pages |
| `ec-catalog-stock` | Product registration and inventory |
| `ec-orders` | Orders, cancellations, and returns |
| `ec-shipping` | Export shipping data and import results |
| `ec-marketing` | Analyze aggregate data |
| `ec-incident` | Handle incidents, fraud, and key rotation |

## 11. Testing

- Unit tests: state transitions, pricing, tokens, and CSV.
- CDK tests: exposure, IAM, encryption, and log retention.
- End-to-end tests: development environment in `us-east-1`, Stripe sandbox, and a minimal Playwright fixture in `test/fixtures/site`.
- Email: verified SES sandbox addresses and the mailbox simulator.

## 12. Legal responsibilities

The merchant is responsible for specified commercial transactions disclosures, return terms, a privacy policy covering US processing, record-retention requirements, and applicable tax and export rules. Consult a tax adviser about whether Stripe's records satisfy retention obligations. EU sales require withdrawal-right and withdrawal-button support first.

The template and DeepSeek Harness are provided without warranty. DeepSeek Harness is a developer preview.

## 13. Assumptions

- Prices are fixed and tax-inclusive; Stripe Tax is not used.
- Import duties are paid by the recipient.
- Shipping rates are fixed by country and currency.

## 14. Verification results

| Item | Result |
|---|---|
| dsh skill loading | Both `.agents/skills` and the plugin were recognized with dsh 0.3.0-rc.5 |
| Stripe to EventBridge to Lambda | Delivery confirmed; the input transformer passes IDs and types only |
| CloudFront OAC POST | Works with a body-hash header; direct Function URL access returns 403 |
| WAF Challenge | Applying it to the full page conflicts with CSP; a dedicated path works |
| DSQL permissions | The read-only role can access only views; deployment sets PITR to seven days through the SDK |

SES address verification succeeded in the development account. Not yet verified: application email delivery and operation with live Stripe keys.
