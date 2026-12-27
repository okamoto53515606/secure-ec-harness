---
name: ec-catalog-stock
description: Register or change products, prices, stock and shipping rates, and check inventory of a secure-ec-harness shop. 商品登録、価格変更、在庫チェック、在庫調整、送料設定。
---

# Products, stock and shipping rates

Calls go through `npm run -s admin -- catalog <action> '<json>' --profile shop-ops`. Add `--dry-run` to preview. A response is `{ok, data:{dryRun, result}, error}`.

Show the user a dry run and get approval before changing prices or shipping rates.

## Actions

| Action | Parameters |
|---|---|
| `upsertProduct` | `{"sku":"TEE-BLK","nameJa":"黒Tシャツ","nameEn":"Black T-shirt","descriptionJa":"","descriptionEn":"","priceJpy":3000,"priceUsd":2500,"active":true}`. Send every field: omitted prices are removed |
| `adjustStock` | `{"sku":"TEE-BLK","delta":10}` or `{"sku":"TEE-BLK","onHand":25}` (exactly one) |
| `setShippingRate` | `{"country":"JP","currency":"jpy","amount":500}`; `"amount":null` removes the destination |
| `publishCatalog` | none. Writes the public `catalog.json` used by the storefront |

- `priceUsd` and USD amounts are in cents. Prices include tax.
- `"active": false` takes a product off sale. Products are never deleted.
- Stock cannot go below the quantity reserved by open checkouts.
- A destination can be bought from only if it has a shipping rate. EU, EEA, UK and sanctioned countries are refused.
- **Run `publishCatalog` after every change**, otherwise the storefront shows old data.

## Inventory check

```bash
npm run -s admin -- query sql '{"sql":"SELECT p.sku, p.name_ja, p.active, i.on_hand, i.reserved, i.available FROM reporting.products p JOIN reporting.inventory i ON i.sku = p.sku ORDER BY i.available"}' --profile shop-ops
```

Report `available` (sellable now), `reserved` (in checkout) and `on_hand` (available plus reserved).
