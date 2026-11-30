import {
  defineIntegration,
  fetchErrorKind,
  type PluginFetchResponse,
  secret,
} from '@transcoda/sdk';
import { z } from 'zod';

// Only the incoming-webhook form: hooks.slack.com/services/<team>/<webhook>/<token>. Workflow
// webhooks (/triggers/...) take a different payload, and nothing else is a Slack webhook.
const WEBHOOK_SHAPE = /^https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9]+$/;

export const WEBHOOK_SHAPE_MESSAGE =
  'The webhook URL must look like https://hooks.slack.com/services/T…/B…/… (a Slack incoming webhook)';

export function webhookShape(url: string): boolean {
  return WEBHOOK_SHAPE.test(url);
}

/**
 * Slack's error code from a webhook answer (`no_text`, `invalid_token`, ...), or null. Slack
 * answers with a short plain-text code; anything else is never repeated, so no text a proxy or
 * an error page put there reaches a message.
 */
export function slackCode(res: PluginFetchResponse): string | null {
  const body = typeof res.body === 'string' ? res.body.trim() : '';
  return /^[a-z_]{1,64}$/.test(body) ? body : null;
}

// What Slack says about a payload it could not post. The connection test sends an empty one on
// purpose: an answer about the payload means Slack found the webhook, and nothing was posted.
const PAYLOAD_CODES = new Set([
  'no_text',
  'invalid_payload',
  'missing_text_or_fallback_or_attachments',
]);

const TEST_TIMEOUT_MS = 10_000;

export const integration = defineIntegration({
  id: 'slack',
  title: 'Slack',
  settings: z.object({
    webhookUrl: secret().describe(
      'Webhook URL (your Slack app → Incoming Webhooks); the whole URL is the secret',
    ),
    notifyOnFailed: z
      .boolean()
      .default(false)
      .describe('Also notify when a job fails (any workflow)'),
  }),
  allowedOrigins: ['https://hooks.slack.com'],
  async test(ctx) {
    const url = String(ctx.settings.webhookUrl ?? '');
    if (!webhookShape(url)) {
      return { ok: false, kind: 'other', message: WEBHOOK_SHAPE_MESSAGE };
    }
    let res: PluginFetchResponse;
    try {
      // The URL itself is the tokenised secret: the host tokenises it and the proxy substitutes it.
      // An incoming webhook has no read endpoint, so the test posts an empty message, which Slack
      // refuses without posting anything.
      res = await ctx.fetch({
        url,
        method: 'POST',
        body: {},
        accept: 'text',
        timeoutMs: TEST_TIMEOUT_MS,
      });
    } catch (e) {
      const kind = fetchErrorKind(e);
      if (kind === null) throw e;
      return { ok: false, kind: 'unreachable', message: `Slack unreachable: ${kind}` };
    }
    const code = slackCode(res);
    if (res.status === 200 || (res.status === 400 && code !== null && PAYLOAD_CODES.has(code))) {
      return { ok: true, message: 'Slack knows this webhook (the test posts nothing)' };
    }
    if (res.status === 403 || res.status === 404) {
      return { ok: false, kind: 'unauthorized', message: 'Slack does not know this webhook' };
    }
    if (res.status === 410) {
      return { ok: false, kind: 'other', message: "The webhook's Slack channel is archived" };
    }
    return {
      ok: false,
      kind: 'other',
      message:
        code === null ? `Slack answered ${res.status}` : `Slack answered ${res.status} (${code})`,
    };
  },
});
