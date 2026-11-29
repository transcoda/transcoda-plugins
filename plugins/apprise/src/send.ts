import { fetchErrorKind, type PluginContext, type PluginFetchResponse } from '@transcoda/sdk';
import { serverUrl, targetOf } from './integration.ts';

/** Apprise's notification types; it picks the icon and colour each service shows from it. */
export type NotifyType = 'info' | 'success' | 'warning' | 'failure';

export interface Notification {
  title: string;
  body: string;
  type: NotifyType;
  /** A tag expression; used only with a configuration key, where it picks the URLs. */
  tag?: string | undefined;
}

export type SendOutcome = { ok: true } | { ok: false; message: string; retryable: boolean };

/** Apprise delivers to every service before it answers, so give it time (a finish run has 5 min). */
export const RUN_TIMEOUT_MS = 60_000;
/** A hook has 30 s in all. */
export const HOOK_TIMEOUT_MS = 25_000;

const fail = (message: string, retryable = false): SendOutcome => ({
  ok: false,
  message,
  retryable,
});

/**
 * One POST to the Apprise API server: `/notify/` with the Apprise URLs in the body (stateless),
 * or `/notify/<key>` for a saved configuration. The URLs and the key are secrets: they go out
 * unchanged (the host swaps them in after its origin check) and are never part of a message.
 * Apprise's answer is never echoed either, since it can name the services it failed to reach.
 */
export async function send(
  plugin: PluginContext,
  n: Notification,
  timeoutMs: number,
): Promise<SendOutcome> {
  const target = targetOf(plugin);
  if (target.kind === 'invalid') return fail(target.message);
  const base = serverUrl(plugin.settings.url);
  const common = { title: n.title, body: n.body, type: n.type, format: 'text' };
  const request =
    target.kind === 'urls'
      ? { url: `${base}/notify/`, body: { urls: target.urls, ...common } }
      : {
          url: `${base}/notify/${encodeURIComponent(target.key)}`,
          body: { ...common, ...(n.tag !== undefined && n.tag !== '' ? { tag: n.tag } : {}) },
        };
  let res: PluginFetchResponse;
  try {
    res = await plugin.fetch({ ...request, method: 'POST', timeoutMs, accept: 'none' });
  } catch (error) {
    const kind = fetchErrorKind(error);
    if (kind === null) throw error;
    if (kind === 'rate-limited') return fail('Apprise rate limited');
    return fail(`Apprise unreachable: ${kind}`, kind === 'timeout');
  }
  return outcomeOf(res.status, target.kind);
}

function outcomeOf(status: number, kind: 'urls' | 'key'): SendOutcome {
  if (status === 204) {
    return fail(
      kind === 'key'
        ? 'Apprise sent nothing: no configuration under this key, or no URL matches the tag'
        : 'Apprise sent nothing',
    );
  }
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 400) {
    return fail(
      kind === 'urls'
        ? 'Apprise refused the request; check the Apprise URLs'
        : 'Apprise refused the request; check the tag',
    );
  }
  if (status === 401 || status === 403) return fail('Apprise refused access');
  if (status === 404) {
    return fail(
      kind === 'key'
        ? 'Apprise has no configuration under this key'
        : 'No Apprise API at this address',
    );
  }
  if (status === 424) return fail('Apprise could not deliver to one or more services');
  if (status === 429) return fail('Apprise rate limited');
  return fail(`Apprise answered ${status}`);
}
