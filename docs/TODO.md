# TODO

詳細は [Blueprint](./BLUEPRINT.md)。各段階は完了条件を満たしてから次へ進む。

## M0. 検証

- [ ] プロジェクト雛形（TypeScript、CDK、テスト）
- [ ] Stripe → EventBridge → Lambda
- [ ] CloudFront OAC → Lambda の POST、WAF Challenge
- [ ] DSQL の接続と読取専用ロール
- [ ] dsh からのスキル読み込み

完了条件: Blueprint の「要検証」がすべて解消し、結果を反映している。

## M1. 基盤

- [ ] CDK: S3、CloudFront、WAF、Lambda、DSQL、EventBridge、SES、Secrets Manager
- [ ] IAM ロール、DB ロール、ログ保持
- [ ] `admin-setup` とマイグレーション

完了条件: 未デプロイの状態から手順どおりにデプロイと削除ができる。

## M2. 注文

- [ ] `/api/checkout`、在庫の仮押さえと解放
- [ ] イベント処理、受注メール（日英）
- [ ] キャンセルと返品（トークン、返金）
- [ ] 30日削除と日次集計

完了条件: サンドボックスで「注文 → キャンセル」と「注文 → 出荷 → 返品」が通る。

## M3. 運用

- [ ] `admin-query`、`admin-catalog`、`admin-order`、`admin-shipping`
- [ ] 出荷 CSV の取得・登録スクリプト
- [ ] スキル8種

完了条件: 人の指示で AI が商品登録から出荷反映まで実行できる（CSV の受け渡しは人）。個人情報が応答に出ない。

## M4. 公開

- [ ] セキュリティレビュー、シークレットスキャン、CI
- [ ] README（日英）、SECURITY.md、免責
- [ ] dsh プラグイン化、`dsh-plugin` トピック、公開

完了条件: 新しい環境で README だけを見て導入できる。
