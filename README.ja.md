# secure-ec-harness

[English](./README.md)

[![npm](https://img.shields.io/npm/v/dsh-secure-ec-harness.svg)](https://www.npmjs.com/package/dsh-secure-ec-harness)
[![npm downloads](https://img.shields.io/npm/dw/dsh-secure-ec-harness.svg)](https://www.npmjs.com/package/dsh-secure-ec-harness)
[![CI](https://github.com/okamoto53515606/secure-ec-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/okamoto53515606/secure-ec-harness/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a.svg)](README.ja.md#はじめかた)
![DeepSeek Harness plugin](https://img.shields.io/badge/dsh%20plugin-0.3.x-4d6bfe.svg)

**管理画面のない**、ゲスト注文専用の EC テンプレートです。店舗は **AI エージェントがスキルで運用**し、**顧客の個人情報は設計から減らしています**（データベースに個人情報の列そのものがありません）。AWS CDK の基盤、Lambda 関数、エージェント用スキルで構成し、決済は Stripe Checkout を使います。

DeepSeek Harness のプラグインとして導入: `dsh plugin --profile headless add dsh-secure-ec-harness`（GitHub からは `dsh plugin --profile headless add github:okamoto53515606/secure-ec-harness`）。

<img src="docs/social-preview.jpg" alt="secure-ec-harness: AWS CDK + Stripe Checkout の AI 運用ゲスト結帳ショップテンプレート">

*テスト環境（ダミーデータ）の画面。ストアフロントはエージェントが作ります。*

> [!WARNING]
> 初期バージョンで、無保証です。実際のお金と個人情報を扱うため、販売前にご自身で確認し、サンドボックスで試し、法務・税務の専門家に相談してください。DeepSeek Harness 自体も「本番向けではない」と明記した開発者プレビューです。本プロジェクトは DeepSeek、Stripe、AWS とは無関係です。

## できること

- CloudFront と AWS WAF の背後に置く S3 の静的サイト。デザインは含まず、エージェントが作ります。
- `POST /api/checkout`、メールで届くキャンセル・返品リンク、日本語と英語、JPY と USD。
- Stripe が顧客情報と決済情報を収集します。出荷用ファイルには氏名・住所が一時的に含まれ、SES は宛先アドレスを処理し、WAF ログには IP アドレスが含まれます。
- 注文は取引完了の30日後に物理削除し、匿名の日次売上だけを残します。
- 管理操作は IAM 認証の Lambda です。エージェントは読取専用の SQL ビューで参照し、固定コマンドで更新します。
- 初期設定、画面、商品・在庫、受注・返品、出荷、マーケティング、障害対応のスキル。

## あえて作らないもの

会員登録、注文履歴、ポイント、レビュー、定期購入、後払い・振込、部分キャンセル・部分返金、交換、デジタル商品、複数倉庫、個人単位のマーケティング、管理画面、EU・EEA・英国への販売（撤回権に未対応）。

## 他の EC 基盤との違い

| | secure-ec-harness | Medusa | Saleor | Shopify Headless |
|---|---|---|---|---|
| 運用する人 | AI エージェント（スキル、`--dry-run` の承認） | 管理画面 | ダッシュボード | Shopify の管理画面 |
| 管理画面 | なし | 同梱 | 同梱 | ホスト提供 |
| 動かす場所 | 自分の AWS アカウント（`npm run deploy`） | 自前のインフラ | 自前、または Saleor Cloud | Shopify の SaaS |
| 自分の DB にある個人情報 | 列そのものがありません。出荷 CSV は短期保存・MFA 必須 | 顧客レコード | 顧客レコード | Shopify が保持 |
| 決済 | Stripe Checkout（自分の Stripe アカウント） | 各種プラグイン | 各種プラグイン | Shopify Payments |
| ライセンス | MIT | MIT（Enterprise Edition の部分を除く） | BSD-3-Clause | 非公開 SaaS |
| 技術 | Node 22+、AWS CDK、Lambda、Aurora DSQL、S3 + CloudFront | Node / TypeScript | Python | TypeScript（Hydrogen） |

2026年12月時点。最新の事実は各プロジェクトで確認してください。このテンプレートは意図的に小さく、ゲスト注文 1 店舗、日本語と英語、JPY と USD だけです。会員、管理画面、複数倉庫が必要なら他を選んでください。

## 構成

```text
ブラウザ ─ CloudFront + WAF ─┬─ S3（静的サイト）
   │                         └─ Lambda Function URL（OAC）── Aurora DSQL
   └─ Stripe Checkout ── EventBridge ── Lambda ── DSQL / SES
AI エージェント ── IAM lambda:InvokeFunction ── 管理 Lambda
```

詳細は [docs/BLUEPRINT.md](./docs/BLUEPRINT.md) を参照してください。

## はじめかた

必要なもの: Node.js 22 以上、`us-east-1` で CDK ブートストラップ済みでデプロイ権限のある AWS 認証情報、Stripe サンドボックスのシークレットキー、dsh プラグインを使う場合は DeepSeek Harness 0.3.x（`>=0.3.0-rc.5`）。

```bash
git clone https://github.com/okamoto53515606/secure-ec-harness.git
cd secure-ec-harness
npm ci && npm test
# .env は自分で作成します（サンドボックスキーのみ）。
printf 'STRIPE_SECRET_KEY=sk_test_...\n' > .env
npm run stripe:setup        # Stripe → EventBridge の宛先を作成
npm run deploy              # CDK、PITR、サンドボックスキー、スキーマ、SES の ID
```

`.env`（コミットしないこと）:

| 変数 | 使う場所 |
|---|---|
| `STRIPE_SECRET_KEY` | `stripe:setup`、`deploy`（サンドボックスキーのみ。Secrets Manager に保存される） |
| `SES_SENDER_EMAIL` | `deploy`: `config/dev.json` の `senderEmail` が空のときに使う |
| `TEST_RECIPIENT_EMAIL` | `deploy`: SES サンドボックスでの検証用アドレス |

メールを送るには `shopName` と `senderEmail`（`config/dev.json` か `.env` の `SES_SENDER_EMAIL`）を設定し、もう一度 `npm run deploy` します。`deploy` が各アドレスの SES ID を作成し、SES から確認メールが届くのでリンクを開いてください。SES サンドボックスでは確認済みのアドレスにしか届きません。実メールを送らずに注文を試すには、Stripe Checkout の購入者のメールアドレスに SES のメールボックスシミュレーター `success@simulator.amazonses.com` を入れます。アプリケーションからの実メール送信は開発アカウントでは未検証です。

`npm run admin -- setup status`（デプロイ用の認証情報）で状態を確認できます。

エージェントの日常運営はデプロイ用の認証情報ではなく `shop-ops` プロファイルで行います。スタックの出力 `OpsRoleArn` と `ShipperRoleArn` から、`skills/ec-setup/SKILL.md` の「Operator accounts」に従って人が `shop-ops` と `shop-shipper` プロファイルを作成します。そのあとエージェントでこのフォルダを開き、「画面を作って」「商品を追加して」「出荷待ちを確認して」のように指示します。

費用: アクセスがなくても、AWS WAF、KMS、Secrets Manager に少額の月額固定費がかかります。

## はじめかた（テストサイト）

空の店舗から出荷までを、メールのリンクも含めてサンドボックスで一通り試す手順です。スクリーンショットはダミーデータで試したテスト環境のものです。

前提: [はじめかた](#はじめかた) を終え、`senderEmail` 宛の SES 検証リンクを開き、`shop-ops` と `shop-shipper` プロファイルを作成済みであること（[ec-setup スキル](./skills/ec-setup/SKILL.md) の「Operator accounts」）。エージェントは `shop-ops` を使い、`shop-shipper` のコマンドは MFA を使って人が実行します。

### 1. 商品・在庫・送料を登録する

`ec-catalog-stock` スキルで `shop-ops` を指定して実行します。価格や送料を変更する前は `--dry-run` の結果を見せて承認を得てください。説明文に改行（制御文字）は入れられません。

```bash
npm run admin -- catalog upsertProduct '{"sku":"TEE-BLK","nameJa":"黒Tシャツ","nameEn":"Black T-shirt","descriptionJa":"","descriptionEn":"","priceJpy":3000,"priceUsd":2500,"active":true}' --profile shop-ops
npm run admin -- catalog adjustStock '{"sku":"TEE-BLK","onHand":10}' --profile shop-ops
npm run admin -- catalog setShippingRate '{"country":"JP","currency":"jpy","amount":500}' --profile shop-ops
npm run admin -- catalog publishCatalog '{}' --profile shop-ops
```

### 2. ストアフロントを構築して公開する

エージェントにストアフロントを作らせます（`ec-storefront` スキル）。CSP が `default-src 'self'` のため、`site/` にはインラインスクリプトや外部リソースを含まない素の静的ファイルを置きます。公開後、CloudFront のキャッシュを無効化します。

```bash
BUCKET=$(aws cloudformation describe-stacks --stack-name sec-ec-dev --region us-east-1 --profile shop-ops \
  --query "Stacks[0].Outputs[?OutputKey=='SiteBucket'].OutputValue" --output text)
aws s3 sync site/ "s3://$BUCKET/" --delete --exclude "data/*" --profile shop-ops --region us-east-1
aws cloudfront create-invalidation --distribution-id <DistributionId> --paths '/*' --profile shop-ops --region us-east-1
```

![テストサイトの画面](docs/screenshot/test_site.png)

### 3. サンドボックスで注文する

`SiteUrl` を開き、数量と配送先を選んで Stripe のボタンを押します。テストカード `4242 4242 4242 4242`、任意の将来の期限、任意の CVC で支払います。

- 注文メールを実受信箱で確認するには、購入者のメールアドレスに **SES で検証済み**のアドレスを入れます（SES サンドボックスでは検証済みの宛先にしか届きません）。
- メールボックスなしで試すには `success@simulator.amazonses.com` を使います。
- テスト注文を繰り返すと Stripe Checkout が hCaptcha を出すことがあります。その場合はブラウザ上で人が解きます。

![エージェントが操作するストアフロントと Stripe Checkout](docs/screenshot/working.png)

注文とメール送信状況を確認します。確認メールにはキャンセルリンクと期限が記載されています。

```bash
npm run admin -- query sql '{"sql":"SELECT order_no, status, total, currency, paid_at FROM reporting.orders ORDER BY created_at DESC LIMIT 5"}' --profile shop-ops
npm run admin -- query sql '{"sql":"SELECT order_no, type, attempts, sent_at FROM reporting.mail_status ORDER BY created_at DESC LIMIT 5"}' --profile shop-ops
```

![キャンセルリンク付きの注文確認メール](docs/screenshot/mail1.png)

### 4. メールのリンクからキャンセルする

リンクを開くだけでは注文内容が表示されるだけで、何も実行されません（`action.html`）。キャンセルは返金を伴うため、ボタンを押す前に画面を確認し、人の承認を得てください。

| 実行前（お支払い済み） | 実行後（キャンセル済み） |
|---|---|
| ![実行前のキャンセル画面](docs/screenshot/cancel1.png) | ![実行後のキャンセル画面](docs/screenshot/cancel2.png) |

キャンセル後は、注文が `cancelled` になり `refunded_at` が入り、在庫が戻り、キャンセルメールが送信され、`audit_log` に actor `customer` が記録されます。Stripe Dashboard でも返金済みとして表示されます。

```sql
SELECT order_no, status, refunded_at FROM reporting.orders ORDER BY created_at DESC LIMIT 5
SELECT sku, on_hand, reserved, available FROM reporting.inventory
```

![Stripe Dashboard: 返金済みと成功のテスト決済](docs/screenshot/stripe_sandbox.png)

![キャンセルメール](docs/screenshot/mail2.png)

### 5. 出荷する

1. エージェントが出荷データを作成します。`paid` の注文（最大200件）が `preparing` になり、キャンセルできなくなります。結果に S3 のキーが入ります。

```bash
npm run admin -- shipping export '{}' --dry-run --profile shop-ops
npm run admin -- shipping export '{}' --profile shop-ops
```

2. **人**が MFA 付きの `shipper` ロールで CSV をダウンロードします。エージェントはダウンロードも中身の確認もしません。使ったらローカルのコピーを削除してください。

```bash
npm run shipping -- download exports/<file>.csv --profile shop-shipper
```

ファイルは `~/sec-ec-shipping/` に保存されます。

![MFA で出荷 CSV をダウンロード](docs/screenshot/download.png)

![ダウンロードした出荷 CSV](docs/screenshot/csv_file.png)

![出荷 CSV の内容（テストデータ）](docs/screenshot/csv_data.png)

3. **人**が次の3列だけの `results.csv` を作ってアップロードします。アップロードはカレントディレクトリ基準でパスを読むため、`~/sec-ec-shipping/` にあるファイルはフルパスで指定します。

```text
order_no,carrier,tracking_number
SE-XXXXXXXXXXXX,Yamato,1234-5678-9012
```

```bash
npm run shipping -- upload ~/sec-ec-shipping/results.csv --profile shop-shipper
```

![結果 CSV のアップロード](docs/screenshot/shipping_results.png)

4. エージェントが結果を取り込みます。注文は `shipped` になり、顧客に追跡番号と返品リンクが送られます。`errors` に修正が必要な行が返ります。

```bash
npm run admin -- shipping importResults '{"key":"imports/results.csv"}' --dry-run --profile shop-ops
npm run admin -- shipping importResults '{"key":"imports/results.csv"}' --profile shop-ops
```

### 6. テストステージを削除する

```bash
npm run destroy -- --stage dev --profile sec-ec-setup
```

SES の ID と CDK のヘルパー用ロググループはスタックの管理外に残ります。[ec-setup スキル](./skills/ec-setup/SKILL.md) の「Remove a non-production stage」を参照してください。

## AWS アカウントと IAM

すべてのリソースは `us-east-1` に `sec-ec-<stage>` の名前で作られます。使う認証情報は2種類で、混ぜないでください。

| 使う人 | 用意するもの |
|---|---|
| セットアップする人 | 一度だけの CDK ブートストラップ用の管理者認証情報と、`stripe:setup`・`deploy`・`destroy`・`admin -- setup status` 用のセットアップ専用 IAM ユーザー（またはロール）。終わったら無効化・削除し、**エージェントには渡さない** |
| エージェント（日常運営） | 専用の IAM ユーザーは不要。`shop-ops` プロファイルで `sec-ec-<stage>-ops` を一時認証情報で assume する |
| 出荷ファイルを扱う人 | 自分の IAM ユーザーに `ops` と `shipper` への `sts:AssumeRole` と MFA デバイス。プロファイル `shop-shipper` |

セットアップ用ユーザーにはスタックをデプロイする権限（CloudFormation、IAM（CDK が作るロール用の `iam:PassRole` を含む）、Lambda、S3、CloudFront、WAFv2、DSQL、EventBridge、SES、Secrets Manager、KMS、SQS、SSM、CloudWatch Logs）が必要です。いちばん簡単なのは、セットアップ時だけ使う `AdministratorAccess` の IAM ユーザーです。権限を絞る場合は、CDK ブートストラップのロールを assume でき、スクリプトが直接呼ぶ API（`sts:GetCallerIdentity`、`cloudformation:DescribeStacks`、`secretsmanager:GetSecretValue`、`secretsmanager:PutSecretValue`、`sesv2:GetEmailIdentity`、`sesv2:CreateEmailIdentity`、`dsql:UpdateCluster`、`sec-ec-<stage>-admin-setup` への `lambda:InvokeFunction`）を許可し、Stripe API へ HTTPS で出られるようにします。

人が手で作る必要があるのは、このセットアップ用の認証情報だけです。`sec-ec-<stage>-ops` と `sec-ec-<stage>-shipper` のロール（と Lambda 用のロール）は `npm run deploy` が自分で作ります。セットアップ用の認証情報があれば `npx cdk bootstrap` と `npm run deploy` はエージェントが実行できます。`shop-shipper` の MFA デバイス登録は人が行います。人が `AdministratorAccess` のユーザーを使う場合は、そのユーザーがすでに両ロールを assume できるので、下のポリシーは不要です（権限を絞ったユーザーにだけ付けます）。

人の IAM ユーザーに付ける日常運営用のポリシーはこれだけです（`shop-shipper` を使う人は MFA デバイスを登録します）:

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

ロールの信頼ポリシーはアカウントルートを信頼するため、実質の制限はこのポリシーと MFA です。あとは `skills/ec-setup/SKILL.md` の「Operator accounts」のとおりプロファイルを作り、エージェントでフォルダを開きます。

## 対応エージェント

スキルは `skills/` の Markdown で、ルールは `AGENTS.md` にあります。DeepSeek Harness 以外ではプラグインは不要です。

### DeepSeek Harness（dsh）

必要なもの: dsh 0.3.x（プラグインが `engines.dsh: ">=0.3.0-rc.5 <0.4.0"` を宣言するため、0.4 系は拒否されます）、Node.js 24.22.3 以上（または 26.13.1 以上。dsh 0.3.0-rc.5 の要件）、pnpm（`dsh plugin` は pnpm に転送されます）。

```bash
npm install -g @deepseek-ai/dsh@0.3.0-rc.5      # または pnpm add -g @deepseek-ai/dsh@0.3.0-rc.5
dsh plugin --profile headless add github:okamoto53515606/secure-ec-harness
```

npm に公開したパッケージ（`dsh-secure-ec-harness`）からも導入できます:

```bash
dsh plugin --profile headless add dsh-secure-ec-harness
```

モデルを設定します（`DEEPSEEK_API_KEY` 環境変数、または dsh の設定画面 `Settings -> Models` に API キーを保存。詳しくは [DeepSeek Harness のリポジトリ](https://github.com/deepseek-ai/deepseek-harness) を参照）。clone したショップのフォルダで起動します:

```bash
cd secure-ec-harness
dsh --profile headless "出荷待ちを確認して"
```

プラグインがスキルをプロバイダー名 `secure-ec` で登録し、スキルはそのフォルダで `npm run admin` を実行します。GitHub または npm（`dsh-secure-ec-harness`）から `headless` プロファイルへ導入できます（dsh 0.3.0-rc.5 で確認済み）。導入後はプロファイルの `package.json` に `dsh-secure-ec-harness` が入ります。

### 他のハーネス

| ハーネス | 開始方法 |
|---|---|
| VS Code（GitHub Copilot） | clone したフォルダを開く。`AGENTS.md` を読み、`.agents/skills` からスキルを読み込みます |
| Claude Code | clone したフォルダを開く。`.claude/skills` からスキルを読み込みます。`AGENTS.md` にも従うよう指示してください |
| `AGENTS.md` を読むエージェント（例: Codex） | clone したフォルダを開く。`.agents/skills` を自動で読まない場合は `skills/<name>/SKILL.md` を指定します |
| その他のエージェント | clone したフォルダを開き、`AGENTS.md` と該当する `skills/<name>/SKILL.md` を読むよう指示します |

管理コマンドはすべて `--profile shop-ops` と `--dry-run` に対応し、承認ルールは `AGENTS.md` にあります。ハーネスに承認画面がない場合は、ドライランの結果と承認を人が確認してください。

## Stripe: まずサンドボックス、その後本番

- まず Stripe のテストモードで始めます。`.env` にはサンドボックスキー（`sk_test_...`）だけを入れます。`deploy` は非本番ステージではサンドボックスキーだけを Secrets Manager に保存し、本番キーは保存しません。`stripe:setup` は渡されたキーのモードに EventBridge のイベント宛先を作ります。
- サンドボックスで一通り試します: テストカード `4242 4242 4242 4242` で注文、キャンセル（返金）、出荷と返品、メールのリンク。返金は `--apply` を付けるまでドライランです。本番と同じように承認してください。
- Stripe のテストと本番は別環境です。サンドボックスキーで作ったイベント宛先は本番モードには存在しません。本番化するときは、人が本番キーを環境変数で指定して（`.env` より優先されます）`stripe:setup` を `prod` に対して実行し、そのあと `npm run deploy -- --stage prod` を実行します。`prod` ステージは削除保護が有効で、削除時にリソースを残し、人の承認が必要です。
- 本番キーを `.env` に入れないでください。人が Stripe の**制限付き**本番キー（Checkout Sessions write、PaymentIntents write、Refunds write、Disputes read）を Secrets Manager の `StripeSecretArn` に直接登録します。AI はキーを見ません。
- 本番決済の前に、Stripe Dashboard で二段階認証を有効にし、Radar のルールを確認し、事業者情報を入力します。
- 本番の店舗はデータベースと設定が別の `prod` ステージです。商品と送料を登録し直し、画面を公開し、SES のドメイン検証（SPF、DKIM、DMARC）を行います。
- 詳しい手順は `skills/ec-setup/SKILL.md` の「Go live」にあります（`.env` の削除を含む）。

## セキュリティの考え方

| 境界 | 守る仕組み |
|---|---|
| 公開 API | WAF（マネージドルール、レート制限、ブラウザ Challenge）、IAM 認証の Function URL、サーバー側の価格計算 |
| 個人情報 | 保持を最小化。Stripe イベント本文は Lambda の手前で除去し、管理関数は配送先住所を返さない |
| AI の権限 | `sec-ec-<stage>-ops` ロール（管理関数とサイトのファイルのみ） |
| 配送先住所 | KMS 暗号化バケット、1日で失効。バケットポリシーで、MFA 必須の `shipper` ロール（人が使う）だけに読み取りを許可 |

重要な限界:

- ロール分離が効くのは、エージェントを別の OS ユーザーかコンテナで動かし、**一時的な ops 認証情報だけ**を渡して、本番キーも置かない場合です。アカウント管理者はポリシーを変更できます。
- 「返金前に確認する」は、AWS ではなくエージェントの承認機能とドライランに依存します。
- モデル提供元には、商品と注文のデータ（個人情報を除く）が送られます。

脆弱性の報告方法は [SECURITY.md](./SECURITY.md) を参照してください。

## 店舗運営者の法的義務

特定商取引法の表記、プライバシーポリシー（米国でのデータ処理を含む）、受注記録の法定期間の保存、税と輸出の規制は、店舗運営者の責任です。

## 開発

```bash
npm run typecheck
npm test                                  # 組み込み Postgres での業務テストと CDK テスト
npx playwright install chromium
npx tsx test/e2e/order.e2e.ts --stage e2e # 画面未設定の別ステージが必要（ec-setup スキル参照）
npm run destroy                           # dev ステージの削除
```

## ライセンス

[MIT](./LICENSE)
