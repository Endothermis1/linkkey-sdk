# Changelog

## 0.1.0 (2026-11-28)

First release.

- 80 typed methods generated from the Linkkey OpenAPI document, plus `call()` by tool name.
- Typed errors by status, with `type`, `requestId`, `candidates`, `retryAfter` and `upgradeUrl`.
- Automatic idempotency keys on writes; retries with backoff on network errors, 5xx and our own rate limit.
- `paginate`, `waitForJob`, `events` (polling), and webhook helpers: `verifyWebhook`, `constructWebhookEvent`, `signWebhook`.
