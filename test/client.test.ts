import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AuthenticationError, ConflictError, ConnectionError, InvalidRequestError, Linkkey, LinkkeyError, OPERATIONS, PaymentRequiredError,
  RateLimitError, ServerError, TimeoutError,
} from '../src/index.ts';

interface Seen { method: string; url: URL; headers: Headers; body: any }

/** A fetch that records each request and answers from a list (the last answer repeats). */
function fake(...answers: Array<[number, unknown, Record<string, string>?] | ((s: Seen) => Response | Promise<Response>)>) {
  const seen: Seen[] = [];
  const f = async (input: string | URL | Request, init: RequestInit = {}) => {
    const s: Seen = { method: init.method ?? 'GET', url: new URL(String(input)), headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : undefined };
    seen.push(s);
    const a = answers[Math.min(seen.length - 1, answers.length - 1)]!;
    if (typeof a === 'function') return a(s);
    return new Response(JSON.stringify(a[1]), { status: a[0], headers: { 'content-type': 'application/json', ...(a[2] ?? {}) } });
  };
  return { seen, fetch: f as typeof fetch };
}
const client = (f: typeof fetch, o: Record<string, unknown> = {}) => new Linkkey({ apiKey: 'lk_live_test', baseUrl: 'https://api.test/', fetch: f, ...o });

test('one method per operation, all 80', () => {
  const lk = client(fake([200, {}]).fetch);
  const names = Object.keys(OPERATIONS);
  assert.equal(names.length, 80);
  for (const n of names) assert.equal(typeof (lk as any)[n.replace(/_(\w)/g, (_, c) => c.toUpperCase())], 'function', n);
});

test('GET puts args in the query; auth, client and account headers are sent', async () => {
  const f = fake([200, { items: [], meta: { linkedin_calls: 0, budget: null, cache: 'none', ms: 3 } }]);
  const lk = client(f.fetch, { accountId: 'acc_1' });
  const r = await lk.searchNetwork({ company: 'Stripe', limit: 5, q: '', tag: undefined });
  const s = f.seen[0]!;
  assert.equal(s.method, 'GET');
  assert.equal(s.url.origin + s.url.pathname, 'https://api.test/v1/network/connections');
  assert.deepEqual(Object.fromEntries(s.url.searchParams), { company: 'Stripe', limit: '5' });
  assert.equal(s.headers.get('authorization'), 'Bearer lk_live_test');
  assert.equal(s.headers.get('x-account-id'), 'acc_1');
  assert.match(s.headers.get('x-linkkey-client')!, /^linkkey-js\//);
  assert.equal(s.headers.get('idempotency-key'), null);
  assert.equal(r.meta?.cache, 'none');
});

test('path parameters are filled and encoded, and required ones are checked', async () => {
  const f = fake([200, { public_id: 'jane doe' }]);
  const lk = client(f.fetch);
  await lk.getProfile({ person: 'jane doe/x' });
  assert.equal(f.seen[0]!.url.pathname, '/v1/profiles/jane%20doe%2Fx');
  assert.throws(() => lk.getProfile({} as any), (e: unknown) => e instanceof InvalidRequestError && /"person" is required/.test(e.message));
});

test('POST sends JSON with an idempotency key, random by default and kept across retries', async () => {
  const f = fake([503, { error: { type: 'unavailable', message: 'busy' } }], [201, { sent: true }]);
  const lk = client(f.fetch, { maxRetries: 1 });
  const r = await lk.sendMessage({ to: 'jane', text: 'hi' });
  assert.equal(r.sent, true);
  assert.equal(f.seen.length, 2);
  assert.deepEqual(f.seen[0]!.body, { to: 'jane', text: 'hi' });
  assert.equal(f.seen[0]!.headers.get('content-type'), 'application/json');
  const k = f.seen[0]!.headers.get('idempotency-key');
  assert.ok(k && k.length >= 16);
  assert.equal(f.seen[1]!.headers.get('idempotency-key'), k);
  const g = fake([200, {}]);
  await client(g.fetch).sendMessage({ to: 'a', text: 'b' }, { idempotencyKey: 'mine-1' });
  assert.equal(g.seen[0]!.headers.get('idempotency-key'), 'mine-1');
});

test('errors become typed classes with type, request id, candidates, retryAfter, upgradeUrl', async () => {
  const cases: Array<[number, string, new (...a: any[]) => LinkkeyError]> = [
    [400, 'invalid_request', InvalidRequestError], [401, 'api_key_revoked', AuthenticationError], [402, 'upgrade_required', PaymentRequiredError],
    [409, 'ambiguous_person', ConflictError], [429, 'budget_exhausted', RateLimitError], [500, 'internal_error', ServerError],
  ];
  for (const [status, type, Cls] of cases) {
    const f = fake([status, { error: { type, message: `m-${type}`, candidates: [{ public_id: 'a', name: 'A' }], upgrade_url: 'https://dash/billing', retry_after: 7 }, request_id: 'req_1' }]);
    await assert.rejects(client(f.fetch).getAccount(), (e: unknown) => {
      assert.ok(e instanceof Cls, `${status} → ${Cls.name}`);
      assert.ok(e instanceof LinkkeyError);
      assert.equal(e.status, status); assert.equal(e.type, type); assert.equal(e.message, `m-${type}`); assert.equal(e.requestId, 'req_1');
      assert.equal(e.candidates?.[0]?.public_id, 'a'); assert.equal(e.retryAfter, 7); assert.equal(e.upgradeUrl, 'https://dash/billing');
      assert.equal(e.name, Cls.name);
      return true;
    });
    assert.equal(f.seen.length, 1, `${type} is not retried`);
  }
});

test('our own rate limit is retried after Retry-After; LinkedIn budgets are not', async () => {
  const f = fake([429, { error: { type: 'rate_limited', message: 'slow down' } }, { 'retry-after': '0' }], [200, { ok: true }]);
  assert.equal((await client(f.fetch).getAccount()).ok, true);
  assert.equal(f.seen.length, 2);
  const g = fake([429, { error: { type: 'budget_exhausted', message: 'daily budget used' } }]);
  await assert.rejects(client(g.fetch).getAccount(), RateLimitError);
  assert.equal(g.seen.length, 1);
});

test('network errors are retried, then raised as ConnectionError', async () => {
  let n = 0;
  const f = (async () => { n++; throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await assert.rejects(client(f, { maxRetries: 1 }).getAccount(), (e: unknown) => e instanceof ConnectionError && e.cause instanceof TypeError);
  assert.equal(n, 2);
});

test('timeouts raise TimeoutError; a caller abort is passed through untouched', async () => {
  const hang = ((_: unknown, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch;
  await assert.rejects(client(hang, { timeoutMs: 30, maxRetries: 0 }).getAccount(), TimeoutError);
  const ac = new AbortController();
  const p = client(hang, { timeoutMs: 10_000 }).getAccount(undefined, { signal: ac.signal });
  ac.abort(new Error('mine'));
  await assert.rejects(p, /mine/);
});

test('non-JSON answers do not crash', async () => {
  const f = fake(() => new Response('<html>bad gateway</html>', { status: 400 }));
  await assert.rejects(client(f.fetch).getAccount(), (e: unknown) => e instanceof InvalidRequestError && e.type === 'bad_response');
});

test('call() takes tool names with or without the linkedin_ prefix', async () => {
  const f = fake([200, { total_connections: 3 }]);
  const lk = client(f.fetch);
  assert.equal((await lk.call('linkedin_network_map', { top: 2 })).total_connections, 3);
  await lk.call('network_map');
  assert.equal(f.seen[1]!.url.pathname, '/v1/network/map');
  assert.throws(() => lk.call('nope'), /unknown tool/);
});

test('paginate follows next_cursor and honours max', async () => {
  const pages = [{ items: [1, 2], next_cursor: 'c1' }, { items: [3, 4], next_cursor: 'c2' }, { items: [5], next_cursor: null }];
  const f = fake((s) => new Response(JSON.stringify(pages[s.url.searchParams.get('cursor') === 'c1' ? 1 : s.url.searchParams.get('cursor') === 'c2' ? 2 : 0])));
  const all: number[] = [];
  for await (const x of client(f.fetch).paginate<'search_network', number>('search_network', { company: 'X' })) all.push(x);
  assert.deepEqual(all, [1, 2, 3, 4, 5]);
  assert.equal(f.seen[2]!.url.searchParams.get('company'), 'X');
  const some: number[] = [];
  for await (const x of client(f.fetch).paginate<'search_network', number>('search_network', {}, { max: 3 })) some.push(x);
  assert.deepEqual(some, [1, 2, 3]);
});

test('waitForJob polls a running job to its result, and raises a failed one', async () => {
  const f = fake([200, { job_id: 'job_1', status: 'running' }], [200, { job_id: 'job_1', status: 'completed', result: { found: 5 } }]);
  const lk = client(f.fetch);
  assert.deepEqual(await lk.waitForJob({ job_id: 'job_1', status: 'running' }, { intervalMs: 1 }), { found: 5 });
  assert.equal(f.seen[0]!.url.pathname, '/v1/jobs/status');
  assert.equal(f.seen[0]!.url.searchParams.get('job_id'), 'job_1');
  assert.deepEqual(await lk.waitForJob({ found: 2 }), { found: 2 }, 'a finished answer is returned as is');
  const g = fake([200, { job_id: 'j', status: 'failed', error: { type: 'linkedin_challenge', message: 'Verify' } }]);
  await assert.rejects(client(g.fetch).waitForJob('j'), (e: unknown) => e instanceof LinkkeyError && e.type === 'linkedin_challenge');
  const h = fake([200, { job_id: 'j', status: 'running' }]);
  await assert.rejects(client(h.fetch).waitForJob('j', { intervalMs: 5, timeoutMs: 20 }), TimeoutError);
});

test('events() yields each new event once and stops on abort', async () => {
  const ac = new AbortController();
  const batches = [
    { items: [{ id: 'e1', type: 'message.received', created_at: '2026-01-01T00:00:01Z' }], next_cursor: null },
    { items: [{ id: 'e1', type: 'message.received', created_at: '2026-01-01T00:00:01Z' }, { id: 'e2', type: 'connection.new', created_at: '2026-01-01T00:00:02Z' }], next_cursor: null },
  ];
  let n = 0;
  const f = fake(() => new Response(JSON.stringify(batches[Math.min(n++, 1)])));
  const got: string[] = [];
  for await (const e of client(f.fetch).events({ types: 'message.received,connection.new', since: '2026-01-01T00:00:00Z', intervalMs: 1, signal: ac.signal })) {
    got.push(e.id);
    if (got.length === 2) ac.abort();
  }
  assert.deepEqual(got, ['e1', 'e2']);
  assert.equal(f.seen[0]!.url.searchParams.get('types'), 'message.received,connection.new');
  assert.equal(f.seen[1]!.url.searchParams.get('since'), '2026-01-01T00:00:01Z');
});

test('the key comes from LINKKEY_API_KEY when not passed, and a missing key fails early', () => {
  const was = process.env.LINKKEY_API_KEY;
  try {
    delete process.env.LINKKEY_API_KEY;
    assert.throws(() => new Linkkey({ fetch: fake([200, {}]).fetch }), /LINKKEY_API_KEY/);
    process.env.LINKKEY_API_KEY = 'lk_live_env';
    assert.equal(new Linkkey({ fetch: fake([200, {}]).fetch }).baseUrl, 'https://linkkey-api-production.up.railway.app');
  } finally {
    if (was === undefined) delete process.env.LINKKEY_API_KEY; else process.env.LINKKEY_API_KEY = was;
  }
});
