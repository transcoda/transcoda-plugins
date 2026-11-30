import { fetchErrorKind, type PluginContext, type PluginFetchResponse } from '@transcoda/sdk';
import type { SlackMessage } from './blocks.ts';
import { slackCode } from './integration.ts';

type JsonValue = PluginFetchResponse['body'];

// The host proxy already retries a 429 once on Retry-After and reports a second one as
// FetchRateLimited, and one timeoutMs deadline covers the whole call, so the plugin does not retry.
// 70 s leaves room for the longest Retry-After the proxy honours.
const POST_TIMEOUT_MS = 70_000;

/** The fetch error kind, or 'failed' for anything else. Never reads the message (it may hold the URL). */
export function errorKind(e: unknown): string {
  return fetchErrorKind(e) ?? 'failed';
}

export type PostResult = { ok: true } | { ok: false; message: string; retryable?: boolean };

const RATE_LIMITED = 'Slack rate limit; try again later';

/** POSTs to the webhook once; no message ever contains the URL. */
export async function postMessage(ctx: PluginContext, m: SlackMessage): Promise<PostResult> {
  const url = String(ctx.settings.webhookUrl ?? '');
  let res: PluginFetchResponse;
  try {
    res = await ctx.fetch({
      url,
      method: 'POST',
      body: m as unknown as JsonValue,
      timeoutMs: POST_TIMEOUT_MS,
      accept: 'text',
    });
  } catch (e) {
    const kind = errorKind(e);
    if (kind === 'rate-limited') return { ok: false, message: RATE_LIMITED };
    return { ok: false, retryable: kind === 'timeout', message: `Slack unreachable: ${kind}` };
  }
  if (res.status >= 200 && res.status < 300) return { ok: true };
  if (res.status === 429) return { ok: false, message: RATE_LIMITED };
  if (res.status === 403 || res.status === 404) {
    return { ok: false, message: 'Slack does not know this webhook' };
  }
  if (res.status === 410) {
    return { ok: false, message: "The webhook's Slack channel is archived" };
  }
  const code = slackCode(res);
  if (res.status === 400) {
    return {
      ok: false,
      message: code === null ? 'Slack refused the message' : `Slack refused the message (${code})`,
    };
  }
  return {
    ok: false,
    message:
      code === null ? `Slack answered ${res.status}` : `Slack answered ${res.status} (${code})`,
  };
}
