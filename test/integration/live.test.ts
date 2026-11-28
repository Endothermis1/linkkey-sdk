// Runs the SDK against a real Linkkey server. Skipped unless both are set:
//   LINKKEY_TEST_BASE_URL  e.g. http://127.0.0.1:8787
//   LINKKEY_TEST_API_KEY   an lk_live_… key with a connected account (the server's mock LinkedIn is fine)
// Read-only, except one message sent with dry_run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthenticationError, Linkkey, NotFoundError } from '../../src/index.ts';

const baseUrl = process.env.LINKKEY_TEST_BASE_URL;
const apiKey = process.env.LINKKEY_TEST_API_KEY;
const skip = !baseUrl || !apiKey ? 'set LINKKEY_TEST_BASE_URL and LINKKEY_TEST_API_KEY' : false;
const lk = () => new Linkkey({ apiKey: apiKey!, baseUrl: baseUrl! });

test('account, usage and health', { skip }, async () => {
  const a = await lk().getAccount();
  assert.equal(typeof a.id, 'string');
  assert.ok(a.meta, 'every answer carries meta');
  assert.equal(typeof (await lk().getUsage({ days: 7 })), 'object');
});

test('network search, pagination and a path parameter', { skip }, async () => {
  const page = await lk().searchNetwork({ limit: 5 });
  assert.ok(Array.isArray(page.items));
  const people: any[] = [];
  for await (const p of lk().paginate('search_network', { limit: 3 }, { max: 7 })) people.push(p);
  assert.ok(people.length > 0 && people.length <= 7);
  assert.equal(new Set(people.map((p) => p.public_id)).size, people.length, 'no repeats across pages');
  const one = await lk().getConnection({ person: people[0].public_id });
  assert.equal(one.public_id ?? one.person?.public_id ?? people[0].public_id, people[0].public_id);
});

test('companies and lookups through call()', { skip }, async () => {
  const r = await lk().call('linkedin_lookup', { kind: 'location', query: 'San Francisco Bay Area' });
  assert.equal(typeof r, 'object');
  assert.ok(!('error' in r));
  assert.equal(typeof (await lk().networkMap({ top: 2 })), 'object');
});

test('a dry-run write and typed errors', { skip }, async () => {
  const people: any[] = [];
  for await (const p of lk().paginate('search_network', { limit: 1 }, { max: 1 })) people.push(p);
  const r = await lk().sendMessage({ to: people[0].public_id, text: 'SDK integration test', dry_run: true });
  assert.equal(r.dry_run, true);
  await assert.rejects(new Linkkey({ apiKey: 'lk_live_not_a_real_key', baseUrl: baseUrl! }).getAccount(), AuthenticationError);
  await assert.rejects(lk().getJobStatus({ job_id: 'job_does_not_exist' }), NotFoundError);
});
