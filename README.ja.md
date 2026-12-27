# secure-ec-harness

[English](./README.md)

**顧客の個人情報の保持を最小限にし**、**管理画面の代わりに AI エージェントが運用する**、ゲスト注文専用の EC テンプレートです。AWS CDK の基盤、Lambda 関数、エージェント用スキルで構成し、決済は Stripe Checkout を使います。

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

### 対応エージェント

スキルは `skills/` にあり、`.agents/skills` と `.claude/skills` からリンクしています。これらを読むエージェントは、clone しただけで認識します。DeepSeek Harness 0.3.x にはプラグインとしても導入できます。

```bash
dsh plugin --profile headless add github:okamoto53515606/secure-ec-harness
```

dsh は clone したショップのフォルダで起動します。プラグインがスキル（プロバイダー名 `secure-ec`）を登録し、スキルはそのフォルダで `npm run admin` を実行します。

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
