import assert from 'node:assert/strict';
import { test } from 'node:test';
import { constructWebhookEvent, signWebhook, verifyWebhook, WebhookSignatureError } from '../src/index.ts';

const secret = 'whsec_test';
const body = JSON.stringify({ id: 'evt_1', event: 'message.received', created_at: '2026-11-28T00:00:00Z', data: { account_id: 'acc_1', text: 'hi' } });

test('a signature made with the secret verifies; anything else does not', async () => {
  const sig = await signWebhook(body, secret);
  assert.equal(await verifyWebhook(sig, body, secret), true);
  assert.equal(await verifyWebhook(sig, `${body} `, secret), false, 'body changed');
  assert.equal(await verifyWebhook(sig, body, 'other'), false, 'wrong secret');
  assert.equal(await verifyWebhook(await signWebhook(body, secret, Math.floor(Date.now() / 1000) - 3600), body, secret), false, 'too old');
  assert.equal(await verifyWebhook('garbage', body, secret), false);
  assert.equal(await verifyWebhook(undefined, body, secret), false);
});

test('matches the server format: t=<unix>,v1=hex(hmac_sha256(secret, t.body))', async () => {
  const { createHmac } = await import('node:crypto');
  const t = Math.floor(Date.now() / 1000);
  const sig = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  assert.equal(await verifyWebhook(sig, body, secret), true);
  assert.equal(sig, await signWebhook(body, secret, t));
});

test('constructWebhookEvent parses Fetch and Node headers, and throws on a bad signature', async () => {
  const sig = await signWebhook(body, secret);
  const fromFetch = await constructWebhookEvent(body, new Headers({ 'X-Linkkey-Signature': sig }), secret);
  assert.deepEqual(fromFetch, { id: 'evt_1', type: 'message.received', createdAt: '2026-11-28T00:00:00Z', data: { account_id: 'acc_1', text: 'hi' } });
  const fromNode = await constructWebhookEvent(body, { 'x-linkkey-signature': sig, 'x-linkkey-event': 'message.received' }, secret);
  assert.equal(fromNode.data.text, 'hi');
  await assert.rejects(constructWebhookEvent(body, { 'x-linkkey-signature': 't=1,v1=00' }, secret), WebhookSignatureError);
});
