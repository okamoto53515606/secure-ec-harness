---
name: ec-incident
description: Health check and incident response for a secure-ec-harness shop (payment events, mail, refunds, fraud, disputes, key leaks, stopping sales). 障害対応、不正対策、ヘルスチェック、販売停止、キー交換。
---

# Health check and incidents

Investigate read-only first. Ask before changing anything.

## Daily check

```sql
SELECT order_no, status, total, currency FROM reporting.orders WHERE status IN ('cancelled','returned') AND refunded_at IS NULL
SELECT order_no, type, attempts, created_at FROM reporting.mail_status WHERE sent_at IS NULL ORDER BY created_at
SELECT order_no, status, created_at FROM reporting.orders WHERE status = 'pending_payment' AND created_at < now() - interval '1 hour'
SELECT at, action, order_no FROM reporting.audit_log WHERE action = 'dispute_opened' ORDER BY at DESC
```

Also, with read access to AWS that the user provides: messages in the `EventFailureQueueUrl` queue, and Lambda logs `/aws/lambda/sec-ec-<stage>-*` for `_failed` and `paid_session_without_order`.

## Attacks and abuse: counts only

**Never read the `aws-waf-logs-*` log group.** Its records hold visitor IP addresses and text written by attackers, which must not enter your context. Use metrics, which the `ops` role can read:

```bash
for rule in ALL ApiRateLimit BrowserChallenge AWSManagedRulesCommonRuleSet AWSManagedRulesKnownBadInputsRuleSet AWSManagedRulesAmazonIpReputationList; do
  for metric in BlockedRequests ChallengeRequests; do
    echo "$rule $metric $(aws cloudwatch get-metric-statistics --namespace AWS/WAFV2 --metric-name $metric \
      --dimensions Name=WebACL,Value=sec-ec-dev Name=Rule,Value=$rule \
      --start-time "$(date -u -d '-24 hours' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" --period 86400 \
      --statistics Sum --query 'sum(Datapoints[].Sum)' --output text --region us-east-1 --profile shop-ops)"
  done
done
```

## Cases

| Symptom | Do |
|---|---|
| Paid in Stripe but not `paid` here | The cleanup job settles it within about 50 minutes. Then check the events function logs and that the EventBridge partner source is `ACTIVE` |
| Refund outstanding | Check `refund_failed` in logs; the user checks the payment in Stripe (balance, dispute) |
| Mail not sent | Is `senderEmail` set and verified? Is SES still in the sandbox? Then `order resendMail` |
| `paid_session_without_order` | A person checks the session in Stripe and refunds if no goods will be sent |
| Card testing, bot orders | Check the WAF counts above; propose a lower `apiRateLimit`, Stripe Radar rules, or AWS WAF Bot Control. If single requests must be examined, a person does it in the AWS console |
| Dispute | The user responds in the Stripe Dashboard with the tracking number |

## Stop selling

Fast and reversible: note the current shipping rates, set each to `"amount": null` (`catalog setShippingRate`), then `publishCatalog`. Checkout then fails with `unavailable_country`; cancel and return links keep working.

## Leaked or suspected key

Tell the user to roll the key in the Stripe Dashboard immediately and put the new one directly into the Secrets Manager secret. Functions pick it up on their next cold start; redeploy to force it. Never handle key values yourself. For AWS credentials, the user deactivates them in IAM and reviews CloudTrail.

## Possible personal data exposure

Stop and tell the user at once. Preserve logs, stop sales if needed, and identify which store was affected (Stripe, shipping bucket, mail). Notification duties (for example reporting to Japan's Personal Information Protection Commission under the APPI) are time-limited: involve the person responsible for legal matters.
