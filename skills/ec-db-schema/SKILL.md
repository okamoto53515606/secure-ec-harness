---
name: ec-db-schema
description: Database definition and read-only SQL for a secure-ec-harness shop. Use before answering any question about orders, stock or sales. DB定義、SQL、集計、調査。
---

# Database and read-only SQL

Aurora DSQL (PostgreSQL compatible). Read through the `reporting` views only; the database role cannot see anything else or write.

```bash
npm run -s admin -- query sql '{"sql":"SELECT status, count(*) FROM reporting.orders GROUP BY status"}' --profile shop-ops
```

One `SELECT` or `WITH` statement, at most 4,000 characters; at most 200 rows are returned (`truncated: true` means there are more). There is no personal data in the database, so never expect names or addresses.

## Views

| View | Columns |
|---|---|
| `reporting.orders` | order_no, status, locale, currency, country, shipping_amount, total, reason_code, carrier, tracking_number, created_at, paid_at, shipped_at, closed_at, refunded_at |
| `reporting.order_items` | order_no, sku, qty, unit_price |
| `reporting.products` | sku, name_ja, name_en, description_ja, description_en, price_jpy, price_usd, active |
| `reporting.inventory` | sku, on_hand, reserved, available |
| `reporting.shipping_rates` | country, currency, amount |
| `reporting.sales_daily` | day, sku, country, currency, qty, amount (net of cancellations and returns, kept long-term) |
| `reporting.audit_log` | at, actor (`customer`, `store`, `system`), action, order_no |
| `reporting.mail_status` | order_no, type, attempts, created_at, sent_at |

## Meaning

- Money is in minor units: JPY in yen, USD in cents. Never add amounts of different currencies.
- Timestamps are UTC. For Japan time: `created_at AT TIME ZONE 'Asia/Tokyo'`.
- `status`: `pending_payment` → `paid` → `preparing` → `shipped` → `return_requested` → `returned`, or `cancelled`.
- Orders are deleted 30 days after `closed_at`. Use `sales_daily` for anything older.
- `refunded_at IS NULL` on a `cancelled` or `returned` order means the refund is still outstanding.
- A mail with `sent_at IS NULL` and `attempts >= 10` was given up.

## Examples

```sql
-- Waiting to be shipped, oldest first
SELECT order_no, country, total, currency, paid_at FROM reporting.orders WHERE status = 'paid' ORDER BY paid_at
-- Low stock
SELECT sku, on_hand, reserved, available FROM reporting.inventory WHERE available < 5 ORDER BY available
-- Net sales of the last 30 days
SELECT sku, currency, sum(qty) AS qty, sum(amount) AS amount FROM reporting.sales_daily
 WHERE day >= current_date - 30 GROUP BY sku, currency ORDER BY amount DESC
```

## Changing the schema

The definition is `src/shared/schema.ts` (tables, views, database roles). Add columns with a new `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statement, never add a column for personal data, then `npm test` and, after approval, `npm run deploy`. DSQL allows one DDL statement per transaction and 3,000 modified rows per transaction.
