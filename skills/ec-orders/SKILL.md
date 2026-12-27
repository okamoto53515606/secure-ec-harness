---
name: ec-orders
description: Check new orders, cancel before shipment, handle returns and refunds, resend mail in a secure-ec-harness shop. 受注チェック、キャンセル、返品、返金、メール再送。
---

# Orders, cancellations and returns

Read with `ec-db-schema`. Change with `npm run -s admin -- order <action> '<json>' --profile shop-ops`.

## Order check

```sql
SELECT status, count(*) AS orders, min(created_at) AS oldest FROM reporting.orders GROUP BY status
SELECT o.order_no, o.status, o.country, o.total, o.currency, o.paid_at, i.sku, i.qty
  FROM reporting.orders o JOIN reporting.order_items i ON i.order_no = o.order_no
 WHERE o.status IN ('paid','preparing','return_requested') ORDER BY o.paid_at
```

Report what needs action: `paid` waits for shipping data, `preparing` for tracking numbers, `return_requested` for the parcel.

## Actions

`cancel`, `confirmReturn` and `rejectReturn` are **dry runs unless `--apply` is given**. Run the dry run, show order number, status and amount, and apply only after the user approves that order.

| Action | Parameters | Effect |
|---|---|---|
| `cancel` | `{"orderNo"}` | `paid` or `preparing` → `cancelled`, full refund, restock, mail |
| `confirmReturn` | `{"orderNo","restock":true\|false}` | `return_requested` → `returned`, full refund, mail. Only after the user says the parcel arrived; ask whether it can be resold |
| `rejectReturn` | `{"orderNo"}` | `return_requested` → `shipped`, mail |
| `resendMail` | `{"orderNo","type":"order_received"\|"shipped"}` | New mail with a new link |

```bash
npm run -s admin -- order cancel '{"orderNo":"SE-XXXXXXXXXXXX"}' --profile shop-ops           # preview
npm run -s admin -- order cancel '{"orderNo":"SE-XXXXXXXXXXXX"}' --apply --profile shop-ops   # execute
```

If `refunded` is false after applying, the refund is retried every 10 minutes; report it and check again (skill `ec-incident`).

Partial cancellations, partial refunds, exchanges and address changes are not supported: cancel and ask the customer to order again.

## Customer inquiries

Ask only for the order number. Never ask for or repeat names, mail addresses or postal addresses. If customer details are needed, tell the user to search the order number (metadata `order_no`) in the Stripe Dashboard themselves.
