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
- [ ] After the recovery and deletion windows expire, verify that the previous dev DSQL recovery data and shipping KMS key are permanently deleted. Do not remove resources from a new deployment. On 2026-12-27 the `sec-ec-dev` and `sec-ec-e2e` shipping KMS keys were still pending deletion until 2027-01-03, and no DSQL clusters remained.

Exit criteria: deploy and remove a fresh environment using the documented steps. Verified with a disposable `e2e` stage.

## M2. Orders

- [x] `/api/checkout` and stock reservation and release.
- [ ] Event handling and order emails in Japanese and English. Event handling and SES address verification were verified, but the test identity was deleted during cleanup; recreate and verify it before testing application email delivery.
- [x] Cancellation and returns, including tokens and refunds.
- [x] Thirty-day deletion and daily aggregates.

Exit criteria: sandbox flows for order → cancellation and order → shipment → return. Verified with test-issued links; delivery and use of emailed links remain unverified.

## M3. Operations

- [x] `admin-query`, `admin-catalog`, `admin-order`, and `admin-shipping`.
- [x] Shipping CSV download and upload scripts.
- [x] Eight skills.
- [ ] In a fresh DeepSeek Harness session with a different LLM, follow the README to set up a new shop and exercise storefront creation, product and stock management, sandbox orders, and shipping operations. Have a person handle shipping files and approvals; record any documentation or workflow gaps.

Exit criteria: from human instructions, AI can register a product through to importing shipment results, with a person handling the CSVs and no personal information in responses. Verified using DeepSeek Harness with only the `ops` role.

## M4. Release

- [x] Security review, secret scan, and CI configuration. The first CI run passed after the first push.
- [x] English and Japanese READMEs, SECURITY.md, and disclaimer.
- [x] Publish the dsh plugin. Local plugin loading is verified and the `dsh-plugin` topic is set. On 2026-12-27 `dsh plugin --profile headless add github:okamoto53515606/secure-ec-harness` succeeded with dsh 0.3.0-rc.5 in an isolated DSH_HOME: the plugin is added to the headless bundles and appears in `--dump-config` as `secure-ec-skills`. Running a task through the plugin with a model remains part of M3.

Exit criteria: a new environment can be set up using the README alone.
