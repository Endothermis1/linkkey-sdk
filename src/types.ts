/** What a call cost. The server adds it to every object answer. */
export interface Meta {
  /** LinkedIn requests this call made as the member. 0 for free reads and public lanes. */
  linkedin_calls: number;
  /** The daily budget the call counted against, if any. */
  budget: { action: string; used: number; limit: number | null } | null;
  cache: 'hit' | 'miss' | 'none';
  /** Server time in milliseconds. */
  ms: number;
}

/** Any JSON object answer. Tool answers differ by tool; see the API reference for each shape. */
export type LinkkeyResponse = Record<string, any> & { meta?: Meta };

/** A page from any list tool. */
export interface Page<T = Record<string, any>> extends LinkkeyResponse {
  items: T[];
  next_cursor?: string | null;
}

/** The answer of a long tool that kept working in the background, and of `getJobStatus`. */
export interface Job extends LinkkeyResponse {
  job_id: string;
  status: 'running' | 'completed' | 'failed';
  kind?: string;
  result?: LinkkeyResponse;
  error?: { type: string; message: string; [k: string]: unknown };
}

/** Per-call options. */
export interface RequestOptions {
  /**
   * Sent as `Idempotency-Key`. A write with the same key is done once; repeats answer `idempotent_replay: true`.
   * Writes get a random key automatically, so an automatic retry can never send twice.
   */
  idempotencyKey?: string;
  /** Act for this account (workspace keys only). Overrides the client's `accountId`. */
  accountId?: string;
  /** Milliseconds before the call is abandoned. Overrides the client's `timeoutMs`. */
  timeoutMs?: number;
  /** Retries for this call. Overrides the client's `maxRetries`. */
  maxRetries?: number;
  /** Abort the call. */
  signal?: AbortSignal;
  /** Extra headers. */
  headers?: Record<string, string>;
}

export interface LinkkeyOptions {
  /** `lk_live_…` (one LinkedIn account) or `lk_admin_…` (a workspace). Default: the `LINKKEY_API_KEY` environment variable. */
  apiKey?: string;
  /** Default: `LINKKEY_BASE_URL`, else the hosted API. */
  baseUrl?: string;
  /** With a workspace key: which account to act as, unless a call says otherwise. */
  accountId?: string;
  /** Default 120 000. Searches that confirm people on their profiles can take a while. */
  timeoutMs?: number;
  /** Retries after a network error, a 5xx, or our own rate limit. Default 2. */
  maxRetries?: number;
  /** A fetch implementation. Default: the global one. */
  fetch?: typeof fetch;
  /** Headers sent with every call. */
  headers?: Record<string, string>;
}
