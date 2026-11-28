// Webhook deliveries are signed: X-Linkkey-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)>.
import { LinkkeyError } from './errors.ts';

/** A delivery body: `{ id, event, created_at, data }`. */
export interface WebhookEvent<T = Record<string, any>> {
  /** The delivery id (also X-Linkkey-Delivery): the same on every retry of one delivery, so you can drop repeats. */
  id: string | undefined;
  /** e.g. `message.received`, `connection.new`, `job.completed`. */
  type: string;
  /** ISO time the event happened. */
  createdAt: string | undefined;
  /** The event's own fields, e.g. `account_id`, `job_id`. */
  data: T;
}

export class WebhookSignatureError extends LinkkeyError {}

const enc = new TextEncoder();

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * True when `signature` (the X-Linkkey-Signature header) was made with `secret` over the raw `body`,
 * within `toleranceSec` of now. Pass the body exactly as received, before any JSON parsing.
 */
export async function verifyWebhook(signature: string | null | undefined, body: string, secret: string, toleranceSec = 300): Promise<boolean> {
  const m = /^t=(\d+),v1=([0-9a-f]+)$/.exec(signature ?? '');
  if (!m || !secret) return false;
  const t = Number(m[1]);
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  return safeEqual(await hmacHex(secret, `${m[1]}.${body}`), m[2] as string);
}

type HeaderSource = Headers | Record<string, string | string[] | undefined>;
function header(h: HeaderSource, name: string): string | undefined {
  if (typeof (h as Headers).get === 'function') return (h as Headers).get(name) ?? undefined;
  const rec = h as Record<string, string | string[] | undefined>;
  const v = rec[name] ?? rec[name.toLowerCase()] ?? Object.entries(rec).find(([k]) => k.toLowerCase() === name)?.[1];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * Verify and parse a delivery in one step. Throws `WebhookSignatureError` when the signature is wrong or stale.
 * `headers` can be a Fetch `Headers` or a Node `IncomingHttpHeaders` object.
 */
export async function constructWebhookEvent<T = Record<string, any>>(body: string, headers: HeaderSource, secret: string, toleranceSec = 300): Promise<WebhookEvent<T>> {
  if (!(await verifyWebhook(header(headers, 'x-linkkey-signature'), body, secret, toleranceSec))) {
    throw new WebhookSignatureError('The webhook signature is missing, wrong or too old.', { type: 'invalid_signature' });
  }
  const env = JSON.parse(body) as { id?: string; event?: string; created_at?: string; data?: T };
  return {
    id: env.id ?? header(headers, 'x-linkkey-delivery'),
    type: env.event ?? header(headers, 'x-linkkey-event') ?? 'unknown',
    createdAt: env.created_at,
    data: (env.data ?? {}) as T,
  };
}

/** Sign a body the way Linkkey does. For tests of your own webhook handler. */
export async function signWebhook(body: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): Promise<string> {
  return `t=${timestamp},v1=${await hmacHex(secret, `${timestamp}.${body}`)}`;
}
