// HTTP as Transcoda's plugin host does it for a plugin's `ctx.fetch`: the host applies `auth`,
// sends a JSON body as JSON, and turns the answer into `{ status, headers, body }` by `accept`
// (`json` by default). Recording sends real requests with `send`; recording and replay both shape
// the answer with `answer`, so a fixture keeps the raw answer and replay treats it exactly like
// the host would. The global fetch stays stubbed (test/setup.ts).
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  FetchFailed,
  FetchRateLimited,
  FetchRefused,
  FetchTimeout,
  fetchErrorKind,
  type PluginFetchInput,
  type PluginFetchResponse,
} from '@transcoda/sdk';
import type { JsonValue } from './normalize.ts';

const DEFAULT_TIMEOUT_MS = 30_000;

/** What the service sent, before the host shapes it for the plugin. */
export interface RawAnswer {
  status: number;
  contentType: string | null;
  text: string;
}

function withAuth(input: PluginFetchInput): { url: URL; headers: Record<string, string> } {
  const url = new URL(input.url);
  const headers: Record<string, string> = { ...input.headers };
  const auth = input.auth;
  if (auth === undefined) return { url, headers };
  if ('basic' in auth) {
    const pair = `${auth.basic.username}:${auth.basic.password}`;
    headers.Authorization = `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`;
  } else if ('bearer' in auth) headers.Authorization = `Bearer ${auth.bearer}`;
  else if ('header' in auth) headers[auth.header.name] = auth.header.value;
  else url.searchParams.append(auth.query.name, auth.query.value);
  return { url, headers };
}

/** Sends `input` for real; a connection failure rejects with the SDK's fetch error kinds. */
export function send(input: PluginFetchInput): Promise<RawAnswer> {
  const { url, headers } = withAuth(input);
  const method = input.method ?? 'GET';
  let payload: Buffer | undefined;
  if (input.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (typeof input.body === 'string') payload = Buffer.from(input.body, 'utf8');
    else {
      payload = Buffer.from(JSON.stringify(input.body), 'utf8');
      if (!Object.keys(headers).some((n) => n.toLowerCase() === 'content-type')) {
        headers['content-type'] = 'application/json';
      }
    }
    headers['content-length'] = String(payload.length);
  }
  const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = transport(url, { method, headers, timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS });
    req.on('timeout', () => req.destroy(new FetchTimeout('the request timed out')));
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (fetchErrorKind(e) !== null) reject(e);
      else if (e.code === 'ECONNREFUSED') reject(new FetchRefused(e.message));
      else reject(new FetchFailed(e.message));
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const type = res.headers['content-type'];
        resolve({
          status: res.statusCode ?? 0,
          contentType: typeof type === 'string' ? type : null,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/**
 * The first Transcoda release whose host hands a non-2xx answer that is not JSON to a plugin that
 * asked for JSON, with its status and the body as a string (transcoda/transcoda#504). Older hosts
 * fail such a request with a `failed` fetch error before the plugin sees the status.
 */
export const TEXT_ERRORS_SINCE = '0.13.0';

/** True when `core` (a Transcoda release, `undefined` for the newest) is `since` or later. */
export function coreAtLeast(core: string | undefined, since: string): boolean {
  if (core === undefined) return true;
  const a = core.replace(/^v/, '').split('.').map(Number);
  const b = since.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return true;
}

/**
 * The raw answer as the host hands it to the plugin; throws the host's fetch errors. `core` is the
 * Transcoda release whose host to act like; left out, the newest (core's `main`).
 */
export function answer(
  raw: RawAnswer,
  accept: PluginFetchInput['accept'],
  core?: string,
): PluginFetchResponse {
  if (raw.status === 429) throw new FetchRateLimited('the service answered 429 Too Many Requests');
  const headers: Record<string, string> = {};
  if (raw.contentType !== null) headers['content-type'] = raw.contentType;
  let body: JsonValue = null;
  const kind = accept ?? 'json';
  if (kind === 'text') body = raw.text;
  else if (kind === 'json' && raw.text.length > 0) {
    try {
      body = JSON.parse(raw.text) as JsonValue;
    } catch {
      const success = raw.status >= 200 && raw.status < 300;
      if (success || !coreAtLeast(core, TEXT_ERRORS_SINCE)) {
        throw new FetchFailed('response is not valid JSON');
      }
      body = raw.text;
    }
  }
  return { status: raw.status, headers, body };
}
