import { FetchTimeout } from '@transcoda/sdk';
import { fakePluginContext, runTest, type ScriptedResponse } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { integration, WEBHOOK_SHAPE_MESSAGE, webhookShape } from './integration.ts';

const URL_OK = 'https://hooks.slack.com/services/T0000EXAMPLE/B0000EXAMPLE/abcDEF123';
const ctx = (webhookUrl: string, responses: ScriptedResponse[] = []) =>
  fakePluginContext({ settings: { webhookUrl }, responses });
const answer = (status: number, body: string): ScriptedResponse => ({
  match: { url: URL_OK, method: 'POST' },
  status,
  body,
});

describe('webhookShape', () => {
  it('accepts only the hooks.slack.com/services form', () => {
    expect(webhookShape(URL_OK)).toBe(true);
    for (const bad of [
      'http://hooks.slack.com/services/T1/B1/abc',
      'https://hooks.slack.com/triggers/T1/1/abc',
      'https://hooks.slack.com/workflows/T1/A1/1/abc',
      'https://hooks.slack.com/services/T1/B1',
      'https://hooks.slack.com/services/T1/B1/abc/def',
      'https://hooks.slack.com/services/T1/B1/abc?x=1',
      'https://hooks.slack.com/services/T1/B1/abc#x',
      'https://hooks.slack.com.example.invalid/services/T1/B1/abc',
      'https://evil.example/https://hooks.slack.com/services/T1/B1/abc',
      'https://slack.com/services/T1/B1/abc',
      'https://user@hooks.slack.com/services/T1/B1/abc',
      'https://hooks.slack.com:8443/services/T1/B1/abc',
      ' https://hooks.slack.com/services/T1/B1/abc',
      '',
    ]) {
      expect(webhookShape(bad), bad).toBe(false);
    }
  });
});

describe('integration', () => {
  it('declares only the hooks.slack.com origin and a secret webhook url', () => {
    expect(integration.allowedOrigins).toEqual(['https://hooks.slack.com']);
    expect(integration.settings.parse({ webhookUrl: URL_OK })).toEqual({
      webhookUrl: URL_OK,
      notifyOnFailed: false,
    });
  });

  it('refuses any other URL without a request, with a clear message', async () => {
    for (const bad of ['https://example.com/hook', 'https://hooks.slack.com/triggers/T1/1/abc']) {
      const c = ctx(bad);
      expect(await runTest(integration, c)).toEqual({
        ok: false,
        kind: 'other',
        message: WEBHOOK_SHAPE_MESSAGE,
      });
      expect(c.calls).toHaveLength(0);
    }
    expect(WEBHOOK_SHAPE_MESSAGE).toContain('https://hooks.slack.com/services/');
  });

  it('posts an empty payload and reads "no_text" as a webhook Slack knows', async () => {
    for (const code of ['no_text', 'invalid_payload']) {
      const c = ctx(URL_OK, [answer(400, code)]);
      expect(await runTest(integration, c)).toEqual({
        ok: true,
        message: 'Slack knows this webhook (the test posts nothing)',
      });
      expect(c.calls[0]).toMatchObject({ method: 'POST', body: {}, accept: 'text' });
    }
    expect(await runTest(integration, ctx(URL_OK, [answer(200, 'ok')]))).toMatchObject({
      ok: true,
    });
  });

  it('maps 403 and 404 to unauthorized', async () => {
    for (const [status, code] of [
      [403, 'invalid_token'],
      [404, 'no_service'],
      [404, 'channel_not_found'],
      [403, 'action_prohibited'],
    ] as const) {
      expect(await runTest(integration, ctx(URL_OK, [answer(status, code)]))).toEqual({
        ok: false,
        kind: 'unauthorized',
        message: 'Slack does not know this webhook',
      });
    }
  });

  it('says when the channel is archived, and maps other answers', async () => {
    expect(await runTest(integration, ctx(URL_OK, [answer(410, 'channel_is_archived')]))).toEqual({
      ok: false,
      kind: 'other',
      message: "The webhook's Slack channel is archived",
    });
    expect(await runTest(integration, ctx(URL_OK, [answer(500, 'rollup_error')]))).toEqual({
      ok: false,
      kind: 'other',
      message: 'Slack answered 500 (rollup_error)',
    });
    expect(await runTest(integration, ctx(URL_OK, [answer(400, 'user_not_found')]))).toEqual({
      ok: false,
      kind: 'other',
      message: 'Slack answered 400 (user_not_found)',
    });
    // A body that is not a Slack code (an error page) is never repeated.
    expect(
      await runTest(integration, ctx(URL_OK, [answer(502, '<html>Bad gateway</html>')])),
    ).toEqual({ ok: false, kind: 'other', message: 'Slack answered 502' });
  });

  it('maps fetch errors to unreachable', async () => {
    expect(await runTest(integration, ctx(URL_OK))).toMatchObject({
      ok: false,
      kind: 'unreachable',
      message: 'Slack unreachable: failed',
    });
    const timeout = {
      ...ctx(URL_OK),
      fetch: async () => {
        throw new FetchTimeout('slow');
      },
    };
    expect(await runTest(integration, timeout)).toMatchObject({
      ok: false,
      kind: 'unreachable',
      message: 'Slack unreachable: timeout',
    });
  });
});
