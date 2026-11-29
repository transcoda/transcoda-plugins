import { defineIntegration, fetchErrorKind, type PluginContext, secret, url } from '@transcoda/sdk';
import { z } from 'zod';

/** Drops trailing slashes in linear time (a `/\/+$/` regex is quadratic on many slashes). */
function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

/** Apprise API's configuration keys: 1 to 128 letters, digits, `_` and `-`. */
const CONFIG_KEY = /^[\w-]{1,128}$/;
/** Apprise tag expressions: names, a comma for OR, a space or `+` for AND. */
export const TAG = /^[-\w, +]{0,128}$/;

export const integration = defineIntegration({
  id: 'apprise',
  title: 'Apprise',
  settings: z.object({
    url: url().describe('Apprise API server'),
    urls: secret()
      .optional()
      .describe(
        'Apprise URLs to notify, separated by a space or comma (tgram://…, mailto://…). They hold passwords and tokens, so the whole field is a secret. Leave empty to use a configuration key.',
      ),
    configKey: secret()
      .optional()
      .describe(
        'Or the key of a configuration saved on the Apprise API server (its /cfg page); kept secret, since anyone with the key can notify through it. Leave empty to use Apprise URLs.',
      ),
    notifyOnFailed: z
      .boolean()
      .default(false)
      .describe('Also notify when a job fails (any workflow)'),
    failedTag: z
      .string()
      .regex(TAG)
      .default('')
      .describe(
        'Tag for failed-job notifications, with a configuration key only. Empty: the configuration’s untagged URLs.',
      ),
  }),
  allowedOrigins: ['$settings.url'],
  async test(ctx) {
    const base = serverUrl(ctx.settings.url);
    const origin = originOf(base);
    const target = targetOf(ctx);
    if (target.kind === 'invalid') return { ok: false, kind: 'other', message: target.message };
    try {
      // /status is a plain health check: it sends nothing to anyone.
      const res = await ctx.fetch({
        url: `${base}/status`,
        headers: { Accept: 'text/plain' },
        accept: 'text',
        timeoutMs: 10_000,
      });
      if (res.status === 401 || res.status === 403) {
        return { ok: false, kind: 'unauthorized', message: `${origin} refused access` };
      }
      const text = typeof res.body === 'string' ? res.body.trim() : '';
      const healthy = res.status === 200 && text === 'OK';
      if (!healthy && (res.status === 200 || res.status === 417) && STATUS_CODES.test(text)) {
        return {
          ok: false,
          kind: 'other',
          message: `Apprise at ${origin} reports a problem: ${text}`,
        };
      }
      if (!healthy) {
        return {
          ok: false,
          kind: 'other',
          message: `${origin} did not answer like an Apprise API server (HTTP ${res.status})`,
        };
      }
      if (target.kind === 'urls') {
        const n = target.count;
        return {
          ok: true,
          message: `Apprise at ${origin} is healthy; ${n} Apprise URL${n === 1 ? '' : 's'} set (each service is checked on the first notification)`,
        };
      }
      return await testConfigKey(ctx, base, origin, target.key);
    } catch (error) {
      const kind = fetchErrorKind(error);
      if (kind !== null) {
        return { ok: false, kind: 'unreachable', message: `Apprise unreachable: ${kind}` };
      }
      throw error;
    }
  },
});

/** `OK`, or the comma-separated problem codes /status answers with; anything else is not echoed. */
const STATUS_CODES = /^[A-Z_]{2,40}(, ?[A-Z_]{2,40}){0,9}$/;

/** Asks for the key's URLs in privacy mode (passwords masked) and reports only how many there are. */
async function testConfigKey(ctx: PluginContext, base: string, origin: string, key: string) {
  const res = await ctx.fetch({
    url: `${base}/json/urls/${encodeURIComponent(key)}?privacy=1`,
    accept: 'json',
    timeoutMs: 10_000,
  });
  if (res.status === 204) {
    return {
      ok: false as const,
      kind: 'other' as const,
      message: `Apprise at ${origin} has no configuration saved under this key`,
    };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false as const,
      kind: 'unauthorized' as const,
      message: `Apprise at ${origin} refused to read this key's configuration`,
    };
  }
  const urls = (res.body as { urls?: unknown } | null)?.urls;
  if (res.status !== 200 || !Array.isArray(urls)) {
    return {
      ok: false as const,
      kind: 'other' as const,
      message: `Apprise at ${origin} answered ${res.status} for this key`,
    };
  }
  const n = urls.length;
  return {
    ok: true as const,
    message: `Apprise at ${origin} is healthy; the configuration key has ${n} URL${n === 1 ? '' : 's'}`,
  };
}

/** The configured server without a trailing slash. */
export function serverUrl(value: unknown): string {
  return stripTrailingSlashes(typeof value === 'string' ? value : '');
}

function originOf(base: string): string {
  try {
    return new URL(base).origin;
  } catch {
    return 'the Apprise server';
  }
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * The Apprise URLs one by one, for counting and the shape check only (the field is sent as it is).
 * A comma separates two URLs only when a scheme follows it, so a comma inside one URL
 * (`mailto://…?to=a@example.com,b@example.com`) stays part of it.
 */
export function splitUrls(urls: string): string[] {
  const parts: string[] = [];
  for (const word of urls.split(/\s+/)) {
    let current: string | null = null;
    for (const piece of word.split(',')) {
      if (current !== null && !SCHEME.test(piece)) {
        current = `${current},${piece}`;
        continue;
      }
      if (current !== null) parts.push(current);
      current = piece === '' ? null : piece;
    }
    if (current !== null) parts.push(current);
  }
  return parts;
}

export type Target =
  | { kind: 'urls'; urls: string; count: number }
  | { kind: 'key'; key: string }
  | { kind: 'invalid'; message: string };

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/**
 * Where a notification goes: the Apprise URLs (sent unchanged, so the host can swap the whole
 * secret in) or a configuration key. Messages never contain either value.
 */
export function targetOf(ctx: PluginContext): Target {
  const { urls, configKey } = ctx.settings;
  if (nonEmpty(urls) && nonEmpty(configKey)) {
    return {
      kind: 'invalid',
      message: 'Fill in Apprise URLs or a configuration key, not both',
    };
  }
  if (nonEmpty(configKey)) {
    if (!CONFIG_KEY.test(configKey)) {
      return {
        kind: 'invalid',
        message: 'The configuration key may only hold letters, digits, _ and - (at most 128)',
      };
    }
    return { kind: 'key', key: configKey };
  }
  if (nonEmpty(urls)) {
    const parts = splitUrls(urls);
    if (!parts.every((p) => SCHEME.test(p))) {
      return {
        kind: 'invalid',
        message:
          'Every Apprise URL must start with its service, such as tgram:// or mailto://; separate them with a space or comma',
      };
    }
    return { kind: 'urls', urls, count: parts.length };
  }
  return { kind: 'invalid', message: 'Fill in Apprise URLs or a configuration key' };
}
