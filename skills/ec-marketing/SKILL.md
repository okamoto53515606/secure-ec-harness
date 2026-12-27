---
name: ec-marketing
description: Analyse sales and plan merchandising for a secure-ec-harness shop using anonymous aggregates. 売上分析、マーケティング、販促企画、商品ページ改善。
---

# Marketing with anonymous data

Query with `ec-db-schema`. `reporting.sales_daily` keeps net sales by day, product, country and currency; `reporting.orders` only holds recent orders.

Useful questions: best and slow sellers, stock cover in days (`available` divided by average daily `qty`), sales by country and language, return and cancel rates by `reason_code`, effect of a price change.

```sql
SELECT date_trunc('week', day)::date AS week, currency, sum(qty) AS qty, sum(amount) AS amount
  FROM reporting.sales_daily GROUP BY 1, 2 ORDER BY 1 DESC, 2
```

Turn findings into proposals: descriptions (`ec-catalog-stock`), pages and banners (`ec-storefront`), prices or shipping rates (need approval).

Not available, by design: customer lists, repeat-purchase analysis, newsletters, abandoned-cart mail, tracking pixels and third-party analytics. Do not add them or export data from Stripe for marketing. Do not put invented reviews, false urgency or false "original prices" on pages.
