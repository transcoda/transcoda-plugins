import { integrationMetadata, secretPaths } from '@transcoda/sdk';
import { runTest } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { integration, splitUrls } from './integration.ts';
import { ctxWith, jsonUrls, statusOk, throwing, withKey } from './test-util.ts';

describe('apprise integration', () => {
  it('reaches only the configured server and marks the URLs and the key as secrets', () => {
    const meta = integrationMetadata(integration);
    expect(meta.allowedOrigins).toEqual(['$settings.url']);
    expect(secretPaths(meta.settingsSchema)).toEqual(['urls', 'configKey']);
    expect(integration.settings.parse({ url: 'http://apprise:8000' })).toMatchObject({
      notifyOnFailed: false,
      failedTag: '',
    });
    expect(() => integration.settings.parse({})).toThrow();
  });

  it('checks /status and counts the Apprise URLs without sending anything', async () => {
    const ctx = ctxWith({}, [statusOk()]);
    expect(await runTest(integration, ctx)).toEqual({
      ok: true,
      message:
        'Apprise at http://apprise.example:8000 is healthy; 2 Apprise URLs set (each service is checked on the first notification)',
    });
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0]?.method ?? 'GET').toBe('GET');
  });

  it('with a configuration key, reports how many URLs the key holds (privacy mode)', async () => {
    const body = { tags: ['tv'], urls: [{ url: 'tgram://1...4/', tags: ['tv'] }] };
    const ctx = ctxWith(withKey, [statusOk(), jsonUrls(200, body)]);
    expect(await runTest(integration, ctx)).toEqual({
      ok: true,
      message: 'Apprise at http://apprise.example:8000 is healthy; the configuration key has 1 URL',
    });
    expect(ctx.calls.map((c) => c.method ?? 'GET')).toEqual(['GET', 'GET']);
  });

  it('reports a key with no saved configuration', async () => {
    const ctx = ctxWith(withKey, [statusOk(), jsonUrls(204)]);
    expect(await runTest(integration, ctx)).toMatchObject({
      ok: false,
      kind: 'other',
      message: 'Apprise at http://apprise.example:8000 has no configuration saved under this key',
    });
  });

  it('reports a locked configuration', async () => {
    const ctx = ctxWith(withKey, [statusOk(), jsonUrls(403)]);
    expect(await runTest(integration, ctx)).toMatchObject({ ok: false, kind: 'unauthorized' });
  });

  it('reports the problem codes /status names', async () => {
    const ctx = ctxWith({}, [statusOk(417, 'CONFIG_PERMISSION_ISSUE, STORE_PERMISSION_ISSUE')]);
    expect(await runTest(integration, ctx)).toEqual({
      ok: false,
      kind: 'other',
      message:
        'Apprise at http://apprise.example:8000 reports a problem: CONFIG_PERMISSION_ISSUE, STORE_PERMISSION_ISSUE',
    });
  });

  it('does not echo an answer that is not Apprise', async () => {
    const ctx = ctxWith({}, [statusOk(200, '<html>login</html>')]);
    expect(await runTest(integration, ctx)).toEqual({
      ok: false,
      kind: 'other',
      message: 'http://apprise.example:8000 did not answer like an Apprise API server (HTTP 200)',
    });
  });

  it('reports refused access and an unreachable server', async () => {
    expect(await runTest(integration, ctxWith({}, [statusOk(401)]))).toMatchObject({
      ok: false,
      kind: 'unauthorized',
    });
    expect(await runTest(integration, throwing())).toEqual({
      ok: false,
      kind: 'unreachable',
      message: 'Apprise unreachable: timeout',
    });
  });

  it.each([
    [{ urls: '' }, 'Fill in Apprise URLs or a configuration key'],
    [{ configKey: 'k' }, 'Fill in Apprise URLs or a configuration key, not both'],
    [{ urls: '', configKey: 'a/b' }, 'The configuration key may only hold'],
    [{ urls: 'tgram://ok, just-a-token' }, 'Every Apprise URL must start with its service'],
  ])('refuses settings it cannot send with (%o) before any request', async (settings, message) => {
    const ctx = ctxWith(settings, []);
    const res = await runTest(integration, ctx);
    expect(res).toMatchObject({ ok: false, kind: 'other' });
    expect(res.message.startsWith(message)).toBe(true);
    expect(ctx.calls).toHaveLength(0);
  });

  it('splits Apprise URLs on spaces, and on a comma only when another URL follows', () => {
    expect(
      splitUrls(
        ' tgram://a/1,json://b/2\n mailto://u@example.invalid?to=a@example.invalid,b@example.invalid, ',
      ),
    ).toEqual([
      'tgram://a/1',
      'json://b/2',
      'mailto://u@example.invalid?to=a@example.invalid,b@example.invalid,',
    ]);
    expect(splitUrls(',,')).toEqual([]);
    expect(splitUrls('just-a-token,tgram://a')).toEqual(['just-a-token', 'tgram://a']);
  });

  it('accepts a comma inside one Apprise URL', async () => {
    const urls = 'mailto://u:pw@example.invalid?to=a@example.invalid,b@example.invalid';
    const res = await runTest(integration, ctxWith({ urls }, [statusOk()]));
    expect(res).toMatchObject({ ok: true });
    expect(res.message).toContain('1 Apprise URL set');
  });
});
