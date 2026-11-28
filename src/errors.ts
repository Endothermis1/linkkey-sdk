// Every API error is { error: { type, message, ...details }, request_id }. The class follows the HTTP status;
// `type` is the exact reason (for example `upgrade_required`, `ambiguous_person`, `budget_exhausted`).

export interface Candidate { public_id: string; name: string; headline?: string }

export class LinkkeyError extends Error {
  /** HTTP status, or 0 when no answer arrived. */
  readonly status: number;
  /** Machine-readable reason, e.g. `insufficient_scope`. */
  readonly type: string;
  /** Quote it when asking for support. */
  readonly requestId: string | undefined;
  /** Everything the server put in `error`, including `type` and `message`. */
  readonly details: Record<string, unknown>;
  /** The response headers, when there was a response. */
  readonly headers: Headers | undefined;

  constructor(message: string, init: { status?: number; type?: string; requestId?: string; details?: Record<string, unknown>; headers?: Headers; cause?: unknown } = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = new.target.name;
    this.status = init.status ?? 0;
    this.type = init.type ?? 'error';
    this.requestId = init.requestId;
    this.details = init.details ?? {};
    this.headers = init.headers;
  }

  /** When a person reference matched several people: pick one and retry with its `public_id`. */
  get candidates(): Candidate[] | undefined {
    return Array.isArray(this.details.candidates) ? (this.details.candidates as Candidate[]) : undefined;
  }

  /** Seconds to wait before trying again, when the server said. */
  get retryAfter(): number | undefined {
    const v = this.details.retry_after ?? this.headers?.get('retry-after');
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
  }

  /** Where to upgrade, on `upgrade_required`. */
  get upgradeUrl(): string | undefined {
    return typeof this.details.upgrade_url === 'string' ? this.details.upgrade_url : undefined;
  }
}

/** 400: the arguments are wrong. */
export class InvalidRequestError extends LinkkeyError {}
/** 401: the key is missing, malformed or revoked. */
export class AuthenticationError extends LinkkeyError {}
/** 402: the plan does not cover this (for example connecting an account on the free plan). See `upgradeUrl`. */
export class PaymentRequiredError extends LinkkeyError {}
/** 403: the key lacks a scope, or the action is not allowed for this account. */
export class PermissionDeniedError extends LinkkeyError {}
/** 404: no such person, company, post, conversation, job or route. */
export class NotFoundError extends LinkkeyError {}
/** 409: the account state blocks it (not connected, reconnect required, restricted) or a person reference was ambiguous. */
export class ConflictError extends LinkkeyError {}
/** 429: our rate limit, or a LinkedIn daily budget. See `retryAfter`. */
export class RateLimitError extends LinkkeyError {}
/** 5xx. */
export class ServerError extends LinkkeyError {}
/** The request never got an answer (DNS, refused, reset). */
export class ConnectionError extends LinkkeyError {}
/** The call took longer than `timeoutMs`. */
export class TimeoutError extends LinkkeyError {}

export function errorFromResponse(status: number, body: unknown, headers: Headers): LinkkeyError {
  const b = (body && typeof body === 'object' ? body : {}) as { error?: Record<string, unknown>; request_id?: string };
  const details = b.error && typeof b.error === 'object' ? b.error : {};
  const message = typeof details.message === 'string' ? details.message : `HTTP ${status}`;
  const init = { status, type: typeof details.type === 'string' ? details.type : 'http_error', requestId: b.request_id ?? headers.get('x-request-id') ?? undefined, details, headers };
  const Cls =
    status === 400 || status === 413 || status === 422 ? InvalidRequestError
    : status === 401 ? AuthenticationError
    : status === 402 ? PaymentRequiredError
    : status === 403 ? PermissionDeniedError
    : status === 404 ? NotFoundError
    : status === 409 ? ConflictError
    : status === 429 ? RateLimitError
    : status >= 500 ? ServerError
    : LinkkeyError;
  return new Cls(message, init);
}
