---
name: ec-storefront
description: Build or change the storefront pages of a secure-ec-harness shop and publish them to S3, including legal pages. フロント画面の構築・修正・公開、特商法表記、プライバシーポリシー。
---

# Storefront

The template ships no design. Write plain static files (for example in `site/`) and publish them to the site bucket.

## Required pages

| File | Purpose |
|---|---|
| `/index.html` | Entry page |
| `/cart.html?lang=` | Cart and checkout button. Stripe returns here on "back" |
| `/thanks.html?lang=&order=` | After payment. Say the confirmation mail will follow; do not claim more |
| `/action.html?lang=#<token>` | Cancel or return page linked from mail |
| legal pages | Japanese specified commercial transactions notice (特定商取引法に基づく表記), privacy policy, return policy, terms |

The return policy must say how to send items back: the mail refers to it. The privacy policy must say that order data is processed by Stripe and by AWS in the United States.

## Public API

Copy `assets/api.js` from this skill unchanged and call `api(path, body)`. It adds the payload hash and passes the WAF browser check.

- `POST /api/checkout` `{country, currency, locale, items:[{sku, qty}], requestId}` → `{checkoutUrl}`. `requestId` is a new `crypto.randomUUID()` per attempt. `country` and `currency` must be a pair listed in `catalog.shipping`.
- `POST /api/action/lookup` `{token}` → `{type: "cancel"|"return", orderNo, status, expiresAt, actionable, reasonCodes, items:[{sku, qty, name}]}`
- `POST /api/action/execute` `{token, reasonCode}` → `{orderNo, status}`

Errors have `error.message`: `invalid_request`, `unavailable_country`, `unknown_sku`, `out_of_stock` (`error.details.sku`), `amount_too_large`, `duplicate_request`, `payment_unavailable`, `not_found`, `not_actionable`, `challenge_failed`, `http_403` (rate limited).

`action.html` must only *show* the order on load and execute after a button press: mail scanners open links.

## Catalog

`GET /data/catalog.json` → `{updatedAt, shopName, cancelDays, returnDays, maxQtyPerItem, shipping:[{country, currency, amount}], products:[{sku, name:{ja,en}, description:{ja,en}, price:{jpy,usd}, inStock}]}`. It is written by `admin catalog publishCatalog`; never edit it by hand. Prices shown are display only; the server decides what is charged.

## Constraints

- Content Security Policy is `default-src 'self'`: no inline `<script>` or `on…=` attributes, no CDN scripts, no external fonts, images or analytics. Inline styles are allowed.
- Insert catalog text with `textContent`, not `innerHTML`.
- No inputs for names, addresses, mail or free text. Stripe Checkout collects them.
- Support Japanese and English (`?lang=ja|en`), with responsive layout and labels on every form control.
- Do not write under `/data/`, `/api/` or `/waf/`, and put no secrets or account identifiers in files.

A working minimal example is in `test/fixtures/site/`.

## Publish

```bash
BUCKET=$(aws cloudformation describe-stacks --stack-name sec-ec-dev --region us-east-1 --profile shop-ops \
  --query "Stacks[0].Outputs[?OutputKey=='SiteBucket'].OutputValue" --output text)
aws s3 sync site/ "s3://$BUCKET/" --delete --exclude "data/*" --profile shop-ops --region us-east-1
```

Then invalidate `/*` on the `DistributionId` output (`aws cloudfront create-invalidation`). `--delete` removes files that are not in `site/`; show the user a `--dryrun` first.
