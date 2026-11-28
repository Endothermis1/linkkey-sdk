import { ConnectionError, errorFromResponse, InvalidRequestError, LinkkeyError, TimeoutError } from './errors.ts';
import { LinkkeyMethods, OPERATIONS, type ToolArgs, type ToolName } from './generated/api.ts';
import type { Job, LinkkeyOptions, LinkkeyResponse, Page, RequestOptions } from './types.ts';
import { VERSION } from './version.ts';

export const DEFAULT_BASE_URL = 'https://linkkey-api-production.up.railway.app';

const env = (name: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
const randomKey = () => (typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

/**
 * The Linkkey client. One method per tool, typed from the API's OpenAPI document.
 *
 * ```ts
 * const lk = new Linkkey({ apiKey: process.env.LINKKEY_API_KEY });
 * const { items } = await lk.findPeople({ ask: '5 investment bankers at Goldman Sachs' });
 * ```
 */
export class Linkkey extends LinkkeyMethods {
  readonly baseUrl: string;
  readonly #apiKey: string;
  readonly #o: { accountId?: string; timeoutMs: number; maxRetries: number; fetch: typeof fetch; headers: Record<string, string> };

  constructor(options: LinkkeyOptions = {}) {
    super();
    const apiKey = options.apiKey ?? env('LINKKEY_API_KEY');
    if (!apiKey) throw new LinkkeyError('Linkkey: pass apiKey or set LINKKEY_API_KEY.', { type: 'missing_api_key' });
    this.#apiKey = apiKey;
    this.baseUrl = (options.baseUrl ?? env('LINKKEY_BASE_URL') ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== 'function') throw new LinkkeyError('Linkkey: no fetch available; pass options.fetch.', { type: 'no_fetch' });
    this.#o = {
      accountId: options.accountId,
      timeoutMs: options.timeoutMs ?? 120_000,
      maxRetries: options.maxRetries ?? 2,
      fetch: f.bind(globalThis),
      headers: options.headers ?? {},
    };
  }

  /** Call any tool by name, as an MCP client would. The `linkedin_` prefix is optional. */
  call<T extends ToolName>(tool: T | `linkedin_${T}`, args?: ToolArgs[T], options?: RequestOptions): Promise<LinkkeyResponse>;
  call(tool: string, args?: object, options?: RequestOptions): Promise<LinkkeyResponse>;
  call(tool: string, args: object = {}, options?: RequestOptions): Promise<LinkkeyResponse> {
    const name = tool.replace(/^linkedin_/, '');
    if (!(name in OPERATIONS)) throw new InvalidRequestError(`Linkkey: unknown tool "${tool}".`, { type: 'unknown_tool' });
    return this._call(name as ToolName, args, options);
  }

  /**
   * Every item of a list tool, following `next_cursor` until the list ends or `max` items have come.
   *
   * ```ts
   * for await (const person of lk.paginate('search_network', { company: 'Stripe' })) console.log(person.name);
   * ```
   */
  async *paginate<T extends ToolName, I = Record<string, any>>(tool: T, args?: ToolArgs[T], options: RequestOptions & { max?: number } = {}): AsyncGenerator<I> {
    const { max = Number.POSITIVE_INFINITY, ...opts } = options;
    let cursor: string | undefined;
    let n = 0;
    do {
      const page = (await this._call(tool, { ...(args ?? {}), ...(cursor ? { cursor } : {}) }, opts)) as Page<I>;
      for (const item of page.items ?? []) {
        if (n++ >= max) return;
        yield item;
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
  }

  /**
   * Long tools (`find_people`, `find_hiring_team`, `find_posts`, big syncs) may answer `{ job_id, status: 'running' }`
   * and keep working. Pass that answer (or a job id) here to get the finished result. Throws the job's error if it failed.
   */
  async waitForJob(jobOrId: string | LinkkeyResponse, options: RequestOptions & { intervalMs?: number; timeoutMs?: number } = {}): Promise<LinkkeyResponse> {
    if (typeof jobOrId === 'object' && !(jobOrId.job_id && jobOrId.status === 'running')) {
      return jobOrId.status === 'completed' && jobOrId.result ? (jobOrId.result as LinkkeyResponse) : jobOrId;
    }
    const jobId = typeof jobOrId === 'string' ? jobOrId : (jobOrId.job_id as string);
    const { intervalMs = 2_000, timeoutMs = 10 * 60_000, ...opts } = options;
    const until = Date.now() + timeoutMs;
    for (let wait = intervalMs; ; wait = Math.min(wait * 1.5, 15_000)) {
      const job = (await this.getJobStatus({ job_id: jobId }, opts)) as Job;
      if (job.status === 'completed') return job.result ?? {};
      if (job.status === 'failed') {
        const e = job.error ?? { type: 'job_failed', message: 'The job failed.' };
        throw new LinkkeyError(e.message, { type: e.type, details: e });
      }
      if (Date.now() + wait > until) throw new TimeoutError(`Job ${jobId} was still running after ${timeoutMs} ms.`, { type: 'job_timeout', details: { job_id: jobId } });
      await sleep(wait, opts.signal);
    }
  }

  /**
   * New events as they happen, by polling `list_events` (no webhook endpoint needed).
   * Stops when `signal` aborts.
   *
   * ```ts
   * for await (const e of lk.events({ types: 'message.received' })) console.log(e.data);
   * ```
   */
  async *events(args: Omit<ToolArgs['list_events'], 'cursor'> & { intervalMs?: number; signal?: AbortSignal } = {}): AsyncGenerator<Record<string, any>> {
    const { intervalMs = 5_000, signal, ...query } = args;
    let cursor: string | undefined;
    let since = query.since ?? query.after ?? new Date().toISOString();
    const seen = new Set<string>();
    while (!signal?.aborted) {
      const page = (await this.listEvents({ ...query, since, ...(cursor ? { cursor } : {}) }, { signal })) as Page;
      for (const e of page.items ?? []) {
        const id = String(e.id ?? '');
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        if (typeof e.created_at === 'string' && e.created_at > since) since = e.created_at;
        yield e;
      }
      if (seen.size > 5_000) seen.clear();
      cursor = page.next_cursor ?? undefined;
      if (!cursor) {
        try { await sleep(intervalMs, signal); } catch { return; }
      }
    }
  }

  protected _call(tool: ToolName, args: object, options: RequestOptions = {}): Promise<LinkkeyResponse> {
    const [method, path, pathParams] = OPERATIONS[tool];
    const rest: Record<string, unknown> = { ...(args as Record<string, unknown>) };
    let url = this.baseUrl + path.replace(/\{(\w+)\}/g, (_, k: string) => {
      const v = rest[k];
      delete rest[k];
      if (v === undefined || v === null || v === '') throw new InvalidRequestError(`Linkkey: "${k}" is required for ${tool}.`, { type: 'invalid_request', details: { param: k } });
      return encodeURIComponent(String(v));
    });
    void pathParams;
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${this.#apiKey}`,
      'x-linkkey-client': `linkkey-js/${VERSION}`,
      ...this.#o.headers,
      ...options.headers,
    };
    const accountId = options.accountId ?? this.#o.accountId;
    if (accountId) headers['x-account-id'] = accountId;
    let body: string | undefined;
    if (method === 'GET' || method === 'DELETE') {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(rest)) {
        if (v === undefined || v === null || v === '') continue;
        q.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
      const s = q.toString();
      if (s) url += `?${s}`;
    } else {
      body = JSON.stringify(rest);
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = options.idempotencyKey ?? randomKey();
    }
    if (method === 'GET' && options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
    return this.#send(method, url, headers, body, options);
  }

  async #send(method: string, url: string, headers: Record<string, string>, body: string | undefined, options: RequestOptions): Promise<LinkkeyResponse> {
    const maxRetries = options.maxRetries ?? this.#o.maxRetries;
    const timeoutMs = options.timeoutMs ?? this.#o.timeoutMs;
    for (let attempt = 0; ; attempt++) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await this.#o.fetch(url, { method, headers, body, signal });
      } catch (cause) {
        if (options.signal?.aborted) throw cause;
        const err = timeout.aborted
          ? new TimeoutError(`Linkkey: no answer after ${timeoutMs} ms (${method} ${new URL(url).pathname}).`, { type: 'timeout', cause })
          : new ConnectionError(`Linkkey: could not reach ${new URL(url).origin}.`, { type: 'connection_error', cause });
        // A timed-out write may have happened; it is only retried because it carries an idempotency key.
        if (attempt < maxRetries) { await sleep(backoff(attempt), options.signal); continue; }
        throw err;
      }
      const text = await res.text();
      let json: unknown;
      try { json = text ? JSON.parse(text) : {}; } catch { json = { error: { type: 'bad_response', message: `Not JSON: ${text.slice(0, 200)}` } }; }
      if (res.ok) {
        if (json && typeof json === 'object' && !Array.isArray(json)) return json as LinkkeyResponse;
        return { data: json } as LinkkeyResponse;
      }
      const err = errorFromResponse(res.status, json, res.headers);
      if (attempt < maxRetries && retryable(err)) { await sleep(err.retryAfter !== undefined ? Math.min(err.retryAfter * 1000, 30_000) : backoff(attempt), options.signal); continue; }
      throw err;
    }
  }
}

// Our own API rate limit and server errors are worth an automatic retry. LinkedIn-side daily budgets
// (`budget_exhausted`) and account problems need a human-scale wait, so they are returned at once.
function retryable(e: LinkkeyError): boolean {
  if (e.status === 429) return e.type === 'rate_limited';
  return e.status === 408 || e.status === 502 || e.status === 503 || e.status === 504 || (e.status >= 500 && e.type !== 'internal_error');
}
const backoff = (attempt: number) => Math.min(500 * 2 ** attempt, 8_000) * (0.5 + Math.random() / 2);
