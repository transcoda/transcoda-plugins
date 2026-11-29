import { assertSecretHygiene } from '@transcoda/plugin-test-utils';
import {
  FetchFailed,
  FetchRateLimited,
  FetchRefused,
  FetchTimeout,
  integrationMetadata,
  nodeMetadata,
  pluginManifest,
  secretPaths,
} from '@transcoda/sdk';
import { runFinish, runFinishRun, runTest } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import plugin, { hooks, integration, notify } from './index.ts';
import {
  ctxWith,
  job,
  jsonUrls,
  KEY,
  runContext,
  SENTINEL,
  stateful,
  stateless,
  statusOk,
  throwing,
  URLS,
} from './test-util.ts';

// The Apprise URLs are the secret: they may travel only as the whole `urls` value of a notify
// body (the host swaps the field back in), never in a URL, header, log line or result.
const urlsClean = (ctx: ReturnType<typeof ctxWith>, outputs: unknown[]) =>
  assertSecretHygiene(ctx, [SENTINEL, URLS, 'tgram://'], outputs, {
    secretInBody: { field: 'urls', value: URLS },
    requireCalls: false,
  });

// The configuration key is the secret: only the request target may name it.
const keyClean = (ctx: ReturnType<typeof ctxWith>, outputs: unknown[]) =>
  assertSecretHygiene(ctx, [KEY], outputs, { secretInUrl: true, requireCalls: false });

const withUrls = { notifyOnFailed: true };
const withKey = { urls: '', configKey: KEY, notifyOnFailed: true };
const echo = `failed to notify ${URLS} for key ${KEY}`;

async function everyEntryPoint(ctxFor: () => ReturnType<typeof ctxWith>) {
  const outputs: unknown[] = [];
  const contexts: ReturnType<typeof ctxWith>[] = [];
  const t = ctxFor();
  outputs.push(await runTest(integration, t).catch((e: Error) => e.message));
  const f = ctxFor();
  outputs.push(await runFinish(notify, { ...runContext(f), model: undefined as never }, {}));
  const r = ctxFor();
  outputs.push(await runFinishRun(notify, runContext(r, { problemsSoFar: ['p'] }), {}));
  const w = ctxFor();
  outputs.push(await runFinishRun(notify, runContext(w, { outcome: 'waiting' }), {}));
  const h = ctxFor();
  outputs.push(await hooks.onJobFailed?.(h, job).catch((e: Error) => e.message));
  contexts.push(t, f, r, w, h);
  return { outputs, contexts };
}

describe('secret hygiene', () => {
  it.each([200, 204, 400, 401, 403, 404, 417, 424, 500])(
    'keeps the Apprise URLs out of everything at %i',
    async (status) => {
      const { outputs, contexts } = await everyEntryPoint(() =>
        ctxWith(withUrls, [statusOk(status, echo), stateless(status, echo)]),
      );
      expect(contexts.some((c) => c.calls.some((call) => call.method === 'POST'))).toBe(true);
      for (const c of contexts) urlsClean(c, outputs);
    },
  );

  it.each([200, 204, 424])(
    'keeps the Apprise URLs out of a healthy connection check and the sends after it (%i)',
    async (status) => {
      const { outputs, contexts } = await everyEntryPoint(() =>
        ctxWith(withUrls, [statusOk(), stateless(status, echo)]),
      );
      expect(contexts.some((c) => c.calls.some((call) => call.method === 'POST'))).toBe(true);
      expect(outputs[0]).toMatchObject({ ok: true });
      for (const c of contexts) urlsClean(c, outputs);
    },
  );

  it.each([200, 204, 400, 401, 403, 404, 424, 500])(
    'keeps the configuration key out of everything at %i',
    async (status) => {
      const body = { urls: [{ url: echo }] };
      const { outputs, contexts } = await everyEntryPoint(() =>
        ctxWith(withKey, [statusOk(), jsonUrls(status, body), stateful(status, echo)]),
      );
      for (const c of contexts) keyClean(c, outputs);
    },
  );

  it('keeps both out of errors from the fetch layer', async () => {
    for (const make of [
      (m: string) => new FetchFailed(m),
      (m: string) => new FetchTimeout(m),
      (m: string) => new FetchRateLimited(m),
      (m: string) => new FetchRefused(m),
    ]) {
      const a = await everyEntryPoint(() => throwing(withUrls, make(echo)));
      for (const c of a.contexts) urlsClean(c, a.outputs);
      const b = await everyEntryPoint(() => throwing(withKey, make(echo)));
      for (const c of b.contexts) keyClean(c, b.outputs);
    }
  });

  it('never echoes settings it refuses', async () => {
    const bad = await runTest(integration, ctxWith({ urls: `not-a-url-${SENTINEL}` }, []));
    expect(JSON.stringify(bad)).not.toContain(SENTINEL);
    const badKey = await runTest(integration, ctxWith({ urls: '', configKey: `${SENTINEL}/x` }));
    expect(JSON.stringify(badKey)).not.toContain(SENTINEL);
  });

  it('marks only the URLs and the key as secret fields, and no node setting', () => {
    expect(secretPaths(integrationMetadata(integration).settingsSchema)).toEqual([
      'urls',
      'configKey',
    ]);
    expect(secretPaths(nodeMetadata(notify).settingsSchema)).toEqual([]);
    const m = pluginManifest(plugin);
    expect(m.integration).toBe('apprise');
    expect(m.hooks).toEqual(['onJobFailed']);
    expect(m.nodes).toEqual(['apprise:notify']);
  });
});
