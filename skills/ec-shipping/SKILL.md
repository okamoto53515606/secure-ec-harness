---
name: ec-shipping
description: Create shipping data for the carrier and record shipment results (tracking numbers) in a secure-ec-harness shop. 出荷データ作成、出荷実績反映、追跡番号。
---

# Shipping

Shipping files contain names and addresses. **You never download, open or create them.** You run the admin function; the user moves the files.

## 1. Create shipping data

```bash
npm run -s admin -- shipping export '{}' --dry-run --profile shop-ops   # which orders
npm run -s admin -- shipping export '{}' --profile shop-ops
```

All `paid` orders (up to 200) become `preparing`, and customers can no longer cancel them. The result has `key`, `count`, `orderNos` and `skipped`; report skipped orders and their reason.

Then tell the user to run this themselves, in their own account (not in your environment):

```bash
npm run shipping -- download <key> --profile shop-shipper
```

It asks for their MFA code and saves the file under `~/sec-ec-shipping/` with the columns `order_no,name,phone,country,postal_code,state,city,line1,line2,items`. The file expires from S3 after about one day; the user deletes the local copy after use. To create it again: `export '{"orderNos":["SE-..."]}'`. Never open that directory.

## 2. Record shipment results

The user prepares a CSV with exactly these three columns and uploads it:

```text
order_no,carrier,tracking_number
SE-XXXXXXXXXXXX,Yamato,1234-5678-9012
```

```bash
npm run shipping -- upload results.csv --profile shop-shipper   # run by the user
npm run -s admin -- shipping importResults '{"key":"imports/results.csv"}' --dry-run --profile shop-ops
npm run -s admin -- shipping importResults '{"key":"imports/results.csv"}' --profile shop-ops
```

Imported orders become `shipped`; the customer gets the tracking number and a return link. `errors` lists row numbers and codes (`invalid_row`, `not_found`, `status_is_<status>`). Ask the user to fix only those rows and upload again; rows imported earlier report `status_is_shipped` and can be ignored.
