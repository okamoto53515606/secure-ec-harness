# TODO

See the [Blueprint](./BLUEPRINT.md). Complete each milestone's exit criteria before moving to the next.

## M0. Validation

- [x] Project scaffold: TypeScript, CDK, and tests.
- [x] Stripe → EventBridge → Lambda.
- [x] CloudFront OAC POST to Lambda and WAF Challenge.
- [x] DSQL connection and read-only role.
- [x] Load skills from dsh.

Exit criteria: resolve the Blueprint's validation items and incorporate the results.

## M1. Infrastructure

- [x] CDK: S3, CloudFront, WAF, Lambda, DSQL, EventBridge, SES, and Secrets Manager.
- [x] IAM roles, database roles, and log retention.
- [x] `admin-setup` and migrations.

Exit criteria: deploy and remove a fresh environment using the documented steps. Verified with a disposable `e2e` stage.

## M2. Orders

- [x] `/api/checkout` and stock reservation and release.
- [ ] Event handling and order emails in Japanese and English. Event handling and SES address verification are verified; application email delivery remains to be tested.
- [x] Cancellation and returns, including tokens and refunds.
- [x] Thirty-day deletion and daily aggregates.

Exit criteria: sandbox flows for order → cancellation and order → shipment → return. Verified with test-issued links; delivery and use of emailed links remain unverified.

## M3. Operations

- [x] `admin-query`, `admin-catalog`, `admin-order`, and `admin-shipping`.
- [x] Shipping CSV download and upload scripts.
- [x] Eight skills.

Exit criteria: from human instructions, AI can register a product through to importing shipment results, with a person handling the CSVs and no personal information in responses. Verified using DeepSeek Harness with only the `ops` role.

## M4. Release

- [x] Security review, secret scan, and CI configuration. The first CI run after push remains unverified.
- [x] English and Japanese READMEs, SECURITY.md, and disclaimer.
- [ ] Publish the dsh plugin. Local plugin loading is verified and the `dsh-plugin` topic is set; installation from GitHub remains to be verified after publication.

Exit criteria: a new environment can be set up using the README alone.
