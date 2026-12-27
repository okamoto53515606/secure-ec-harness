# secure-ec-harness Blueprint (v1)

ゲスト注文専用の、AI が運用するサーバーレス EC テンプレート。[TODO](./TODO.md) とあわせて使う。

## 1. 原則（優先順）

1. **個人情報を自社の AWS に残さない。** 保管は Stripe に任せる。
2. **LLM に個人情報と秘密情報を渡さない。**
3. **LLM ファースト運用。** 管理画面は持たず、スキルと管理 Lambda で操作する。
4. **最小構成。** 迷った機能は作らない。

「個人情報を残さない」は、責任がなくなるという意味ではない。Stripe 上のデータの管理責任は事業者にある。

## 2. スコープ

**対象**: 物理商品、ゲスト注文、Stripe の即時売上（カード・ウォレット）、日本語と英語、JPY と USD、日本と EU・英国以外の指定国。

**対象外（v1）**

- 会員登録、ログイン、注文履歴、ポイント、お気に入り、レビュー
- コンビニ払い・銀行振込・後払い、与信と後日売上、定期購入
- 管理画面
- 注文後の内容変更、部分キャンセル、部分返品、交換
- デジタル商品、予約販売、複数倉庫
- 個人単位のマーケティング（メルマガ、カゴ落ち通知など）
- EU・英国への販売、日英以外の言語
- フロント画面（スキルを使って AI が作る。テンプレートには含めない）

## 3. 構成

リージョンはすべて `us-east-1`。

```mermaid
flowchart LR
  B[購入者] --> CF[CloudFront + WAF]
  CF --> S3[(S3 静的サイト)]
  CF -->|OAC| API[公開 Lambda]
  API --> DB[(Aurora DSQL)]
  API --> ST[Stripe Checkout]
  B --> ST
  ST -->|イベント| EB[EventBridge]
  EB --> EV[イベント Lambda]
  EV --> DB
  EV --> M[メール Lambda] --> SES[SES]
  H[AI ハーネス] -->|IAM Invoke| AD[管理 Lambda]
  AD --> DB
  AD --> ST
```

- 実装は TypeScript、AWS CDK、Node.js 24。
- DSQL への接続は IAM 認証。VPC は使わない。
- リソース名は `sec-ec-` で始め、同じアカウントの他システムと分ける。

## 4. 個人情報の扱い

| 場所 | 入るもの | 対策 |
|---|---|---|
| Stripe | 氏名、住所、メール、電話、注文内容 | 長期保管先。2要素認証、制限付き API キー |
| DSQL | 個人情報なし | 注文データは取引完了の30日後に削除。PITR は7日 |
| SES | 送信時の宛先 | 開封・クリック追跡は無効。抑制リストの扱いを手順化 |
| 出荷 CSV（S3） | 氏名、住所、電話 | KMS 暗号化、1日で失効するライフサイクル（実削除は最大約2日） |
| ログ | IP アドレス（WAF） | 本文・メール・トークンを出力しない。保持14日 |
| LLM | 個人情報なし | 管理 Lambda は個人情報を返さない |

購入者の自由記述欄は作らない（返品理由はコード選択）。個人情報の混入とプロンプトインジェクションを防ぐ。

## 5. 注文と状態

```mermaid
stateDiagram-v2
  [*] --> pending_payment: Checkout 作成（在庫仮押さえ）
  pending_payment --> [*]: 期限切れ（解放して削除）
  pending_payment --> paid: 決済完了
  paid --> cancelled: 購入者（10日以内）または店舗
  paid --> preparing: 出荷データ作成
  preparing --> cancelled: 店舗のみ
  preparing --> shipped: 出荷実績反映
  shipped --> return_requested: 購入者（期限内）
  return_requested --> returned: 返品確認と返金
  return_requested --> shipped: 返品却下
```

| 状態 | 表示名 | 遷移時の処理 |
|---|---|---|
| `pending_payment` | 決済待ち | Checkout の期限は30分 |
| `paid` | 受注済 | 受注メール（キャンセル URL） |
| `cancelled` | 出荷前キャンセル | 全額返金、在庫戻し、メール |
| `preparing` | 出荷準備中 | 購入者キャンセル不可 |
| `shipped` | 出荷済 | 出荷メール（返品 URL、追跡番号） |
| `return_requested` | 返品受付 | 返送先の案内メール |
| `returned` | 返品 | 全額返金、メール。在庫戻しは人が判断 |

- 遷移は「現在の状態が一致する場合だけ更新」とし、競合時は再試行する。
- 返品期限は出荷から10日が初期値で、設定で変更できる。
- **取引完了日** `closed_at` は、キャンセル日、返金日、または返品期限の満了日。返品を却下した注文は `shipped` に戻る。
- 状態・追跡番号・日付は Stripe の PaymentIntent の metadata にも記録する。
- 長期の分析には、個人情報のない日次集計 `sales_daily` を残す。

## 6. データモデル

| テーブル | 主な列 |
|---|---|
| `products` | sku, name_ja, name_en, price_jpy, price_usd, active |
| `inventory` | sku, on_hand, reserved |
| `shipping_rates` | country, currency, amount |
| `orders` | id, order_no, status, locale, currency, country, total, stripe_session_id, stripe_payment_intent_id, carrier, tracking_number, created_at, paid_at, shipped_at, closed_at |
| `order_items` | order_id, sku, qty, unit_price |
| `action_tokens` | token_hash, order_id, type, expires_at, used_at |
| `mail_outbox` | order_id, type, attempts, sent_at |
| `stripe_events` | event_id, processed_at |
| `audit_log` | at, actor, action, order_no |
| `sales_daily` | date, sku, country, currency, qty, amount |

DSQL は1トランザクションで3,000行まで、DDL は1文まで。削除は分割して行う。

## 7. 公開 API

すべて `POST`。静的サイトと API は同一オリジンとし、CORS は許可しない。

| パス | 入力 | 出力 |
|---|---|---|
| `/api/checkout` | country, currency, locale, items[{sku, qty}], requestId | checkoutUrl |
| `/api/action/lookup` | token | type, orderNo, items, status, expiresAt |
| `/api/action/execute` | token, reasonCode | status |

- 価格と送料はサーバー側だけで決める。配送先の国は先に選ばせ、Checkout の配送先もその国に限定する。
- クライアントは本文の SHA-256 を `x-amz-content-sha256` に付ける（OAC の要件。防御策ではない）。
- トークンは256ビットの乱数。URL の `#` 以降に置き、DB にはハッシュだけを保存する。
- メールのリンクは確認画面を開くだけで、ボタン操作で確定する。

## 8. 管理 Lambda の I/F

呼び出しは IAM 認証の `lambda:InvokeFunction` のみ。

```jsonc
// request
{ "action": "cancel", "params": { "orderNo": "..." }, "dryRun": true, "requestId": "uuid" }
// response
{ "ok": true, "data": {}, "error": null } // error: { "code": "...", "message": "..." }
```

| 関数 | action | 備考 |
|---|---|---|
| `admin-setup` | migrate, status | スキーマと DB ロールの作成 |
| `admin-query` | sql | 読取専用ロール、`reporting` ビューのみ、件数上限 |
| `admin-catalog` | upsertProduct, adjustStock, setShippingRate, publishCatalog | 公開用 `catalog.json` を出力 |
| `admin-order` | cancel, confirmReturn, rejectReturn, resendMail | 返金を伴う操作は人の承認が必須 |
| `admin-shipping` | export, importResults | 個人情報と URL は返さず、キーと件数だけ返す |

承認は v1 ではハーネスの承認プロンプトと `dryRun` に頼る。

**出荷の流れ**

1. AI が `export` を実行する。対象は `preparing` に変わり、CSV が S3 に出力される。
2. 人が自分の権限でダウンロードする（`scripts/` を用意）。
3. 人が実績 CSV（`order_no, carrier, tracking_number` の3列のみ）をアップロードする。
4. AI が `importResults` を実行する。

CSV の数式インジェクションは出力時に無害化する。

## 9. セキュリティ対策

- **WAF**: AWS マネージドルール、IP レピュテーション、`/api/*` のレート制限、Challenge（方式は要検証）。Bot Control は任意。
- **不正注文**: Stripe Radar、1注文の数量と金額の上限、`requestId` による冪等化。
- **イベント**: 公開 Webhook は持たない。EventBridge の input transformer で ID と種類だけを Lambda に渡し、内容は Stripe から取り直す。
- **秘密情報**: Secrets Manager に保管する。本番の制限付きキーは人が直接登録し、AI が読める場所に置かない。
- **DB**: Lambda ごとに DB ロールを分ける。
- **供給網**: 依存を最小にし、lockfile 固定、`npm audit`、シークレットスキャンを CI で実行する。

### IAM ロール

| ロール | 使う人 | 権限 |
|---|---|---|
| deploy | AI（人の承認つき） | CDK デプロイ |
| ops | AI（日常運用） | 管理 Lambda の実行、サイトの更新、キャッシュ削除 |
| shipper | 人 | 出荷 CSV の取得、実績 CSV の登録 |

ハーネスに管理者権限を渡すと分離は効かない。本番の日常運用では ops の認証情報だけを渡す。

## 10. スキル

`skills/<name>/SKILL.md` を本体とし、`dsh/` は薄いプラグイン包装にする。

| スキル | 業務 |
|---|---|
| `ec-setup` | 初期設定、デプロイ |
| `ec-db-schema` | DB 定義と参照 SQL |
| `ec-storefront` | フロント画面と法定ページの作成 |
| `ec-catalog-stock` | 商品登録、在庫確認 |
| `ec-orders` | 受注確認、キャンセル、返品 |
| `ec-shipping` | 出荷データ作成、実績反映 |
| `ec-marketing` | 匿名集計による分析 |
| `ec-incident` | 障害と不正への対応、キーの交換 |

## 11. テスト

- 単体テスト: 状態遷移、価格計算、トークン、CSV。
- CDK テスト: 公開範囲、IAM、暗号化、ログ保持。
- 通しテスト: `us-east-1` の開発環境と Stripe サンドボックス。画面は `test/fixtures/site` の最小ページと Playwright を使う。
- メール: SES サンドボックスの検証済みアドレスとシミュレーターを使う。

## 12. 法務（利用者の責任。README に明記）

- 特定商取引法の表記、返品特約、プライバシーポリシー（米国への越境移転を含む）。
- 受注記録の保存義務（原則7年）。Stripe の記録で足りるかは税理士に確認する。
- EU に販売する場合は、14日の撤回権と撤回ボタンの対応が先に必要。
- 本テンプレートと DeepSeek Harness は無保証。特に DeepSeek Harness は開発者プレビュー。

## 13. 仮定（変更があれば指示）

- 価格は税込の固定額で、Stripe Tax は使わない。
- 輸入関税は受取人の負担とする。
- 送料は国と通貨ごとの定額とする。

## 14. 要検証

1. dsh プラグインからのスキル配布。
2. Stripe の EventBridge 送信先の作成とイベント受信。
3. CloudFront OAC 経由の POST。
4. WAF Challenge を API に適用する方式。
5. DSQL のビューと読取専用ロールの権限分離。
