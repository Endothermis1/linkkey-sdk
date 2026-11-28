# Linkkey TypeScript SDK

The official client for [Linkkey](https://linkkey-web-production.up.railway.app): one API key that acts as one LinkedIn account. Use it to search people and companies, find who is hiring, read profiles, posts and conversations, and send messages and invitations, from your app or your agent.

- **Typed from the API.** All 80 tools are methods with typed, documented arguments, generated from the API's OpenAPI document.
- **Zero dependencies.** Works in Node 20+, Bun, Deno and Cloudflare Workers (anything with `fetch`). Keep keys on a server: a key acts as a LinkedIn account, so never ship one to a browser.
- **Safe retries.** Writes carry an idempotency key, so an automatic retry never sends twice.
- **Built-in helpers:** pagination, long-running jobs, an event stream, webhook verification, and typed errors.

## Install

```bash
npm install github:Endothermis1/linkkey-sdk
```

## Quick start

Get a key from the [dashboard](https://linkkey-dashboard-production.up.railway.app), then:

```ts
import { Linkkey } from 'linkkey';

const lk = new Linkkey({ apiKey: process.env.LINKKEY_API_KEY });

// Plain words in, real people out. Runs on public sources by default; no LinkedIn account is used.
const bankers = await lk.waitForJob(await lk.findPeople({ ask: '5 investment bankers at Goldman Sachs' }));
for (const p of bankers.items) console.log(p.name, p.title, p.profile_url);

// Your own network is free to search (no LinkedIn calls).
const { items } = await lk.searchNetwork({ company: 'Stripe', seniority: 'founder', limit: 10 });

// Write as the member. dry_run shows what would be sent.
await lk.sendMessage({ to: items[0].public_id, text: 'Hey! Quick question.', dry_run: true });
```

Without `apiKey`, the client reads `LINKKEY_API_KEY`. Without `baseUrl`, it reads `LINKKEY_BASE_URL` and then uses the hosted API. To use your own server, set `baseUrl`.

## What you can call

Every method takes one arguments object and an optional `RequestOptions`. See [docs/REFERENCE.md](docs/REFERENCE.md) for the full list:

| Area | Methods (a few) |
|---|---|
| Find | `findPeople`, `findHiringTeam`, `findPosts`, `findEmail` |
| Search | `searchPeople`, `searchCompanies`, `searchJobs`, `searchPosts`, `peopleAtCompany`, `lookup` |
| Network | `searchNetwork`, `getConnection`, `networkMap`, `mutualConnections`, `findIntroPaths`, `syncNetwork` |
| Profiles | `getProfile`, `getCompany`, `getContactInfo`, `getRelationship` |
| Messaging | `listConversations`, `getConversation`, `sendMessage`, `replyInThread`, `reactToMessage` |
| Invitations | `sendInvitation`, `listInvitations`, `acceptInvitation`, `withdrawInvitation` |
| Posts | `listPosts`, `createPost`, `reactToPost`, `commentOnPost`, `listPostReactors` |
| Outbox and monitors | `queueActions`, `listOutbox`, `createMonitor`, `getMonitorMatches` |
| Account | `getAccount`, `getUsage`, `createConnectLink`, `listEvents`, `getJobStatus` |

You can also call any tool by its MCP name: `lk.call('linkedin_network_map', { top: 5 })`.

Every answer includes `meta`, which shows what the call cost:

```ts
const r = await lk.getProfile({ person: 'https://www.linkedin.com/in/someone' });
r.meta; // { linkedin_calls: 1, budget: { action: 'profile', used: 12, limit: 150 }, cache: 'miss', ms: 840 }
```

## Pagination

```ts
for await (const person of lk.paginate('search_network', { company: 'Figma' }, { max: 200 })) {
  console.log(person.name);
}
```

## Long-running searches

The `findPeople`, `findHiringTeam` and `findPosts` searches confirm each person on their profile, which can take a while. When a search takes longer, it answers `{ job_id, status: 'running' }` and keeps working in the background. Pass any answer to `waitForJob`. It returns finished answers as they are and polls running jobs:

```ts
const result = await lk.waitForJob(await lk.findPosts({ ask: 'people hiring software engineers' }), { timeoutMs: 5 * 60_000 });
```

## Connecting a LinkedIn account

Account-free tools (public search, `findPeople`, lookups) work with just a key. To act as a member, connect their account with a hosted link they open in their browser:

```ts
const { url } = await lk.createConnectLink({ success_url: 'https://your.app/connected' });
```

The member signs in to LinkedIn in that browser window; your app never sees their password or cookies.

## Errors

Every failure is a `LinkkeyError`, with `status`, `type` (the exact reason), `message` and `requestId`. The subclass follows the HTTP status:

| Class | Status | Typical `type` |
|---|---|---|
| `InvalidRequestError` | 400 | `invalid_request`, `confirmation_required` |
| `AuthenticationError` | 401 | `missing_api_key`, `api_key_revoked` |
| `PaymentRequiredError` | 402 | `upgrade_required` (see `e.upgradeUrl`) |
| `PermissionDeniedError` | 403 | `insufficient_scope` |
| `NotFoundError` | 404 | `person_not_found`, `job_not_found` |
| `ConflictError` | 409 | `ambiguous_person` (see `e.candidates`), `account_reconnect_required` |
| `RateLimitError` | 429 | `rate_limited`, `budget_exhausted` (see `e.retryAfter`) |
| `ServerError` | 5xx | |
| `ConnectionError`, `TimeoutError` | none | no answer |

```ts
import { ConflictError } from 'linkkey';

try {
  await lk.sendMessage({ to: 'Alex Chen', text: 'Hi' });
} catch (e) {
  if (e instanceof ConflictError && e.candidates) {
    await lk.sendMessage({ to: e.candidates[0].public_id, text: 'Hi' });
  } else throw e;
}
```

**Retries.** Up to `maxRetries` (default 2), the client retries network errors, timeouts, 502/503/504 and our own `rate_limited` answers, honouring `Retry-After`. It never retries LinkedIn's daily budgets (`budget_exhausted`) or account problems, because those need a person or a longer wait.

## Webhooks

```ts
import { constructWebhookEvent } from 'linkkey';

// In your handler, with the raw body exactly as received:
const event = await constructWebhookEvent(rawBody, request.headers, process.env.LINKKEY_WEBHOOK_SECRET);
if (event.type === 'message.received') { /* event.data */ }
```

The function throws `WebhookSignatureError` when the signature is wrong or more than 5 minutes old. `verifyWebhook(signature, body, secret)` gives a plain true or false instead. `signWebhook` signs test payloads for your own tests.

If you can't run a webhook endpoint, `lk.events({ types: 'message.received' })` polls for new events.

## Options

```ts
new Linkkey({
  apiKey: 'lk_live_…',    // or lk_admin_… for a workspace; default LINKKEY_API_KEY
  baseUrl: 'https://…',   // default LINKKEY_BASE_URL, then the hosted API
  accountId: 'acc_…',     // with a workspace key: which account to act as
  timeoutMs: 120_000,
  maxRetries: 2,
  fetch,                  // a custom fetch
  headers: {},            // sent with every call
});

// Per call:
await lk.sendMessage(args, { idempotencyKey: 'order-42', accountId: 'acc_…', timeoutMs: 30_000, signal });
```

## Examples

See [`examples/`](examples): find people, recruiters, network search with a message, a webhook server, and the event stream.

## Development

```bash
npm install
npm test                                    # unit tests, no network
npm run generate                            # rebuild src/generated and docs from openapi.json
npm run generate -- --url https://HOST/openapi.json   # refresh the API snapshot first
npm run check                               # what CI runs
```

To run the integration tests against a real server:

```bash
LINKKEY_TEST_BASE_URL=http://127.0.0.1:8787 LINKKEY_TEST_API_KEY=lk_live_… npm run test:integration
```

## License

MIT
