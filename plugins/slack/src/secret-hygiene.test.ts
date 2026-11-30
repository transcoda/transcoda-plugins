import { assertSecretHygiene } from '@transcoda/plugin-test-utils';
import {
  FetchFailed,
  FetchRateLimited,
  FetchTimeout,
  type HookJob,
  integrationMetadata,
  nodeMetadata,
  pluginManifest,
  secretPaths,
} from '@transcoda/sdk';
import {
  fakeHookContext,
  fakePluginContext,
  runTest,
  type ScriptedResponse,
} from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import plugin, { hooks, integration, notify } from './index.ts';

const SENTINEL = 'SENTINELsecret9f3a';
const HOOK = `https://hooks.slack.com/services/T0000EXAMPLE/B0000EXAMPLE/${SENTINEL}`;
const settings = { webhookUrl: HOOK, notifyOnFailed: true };

const echoing = (status: number): ScriptedResponse[] => [
  { match: { url: HOOK }, status, body: status === 400 ? 'no_text' : `nope ${HOOK}` },
  { match: { url: HOOK }, status, body: `nope ${HOOK}` },
];
const failing = (err: Error) => {
  const ctx = fakePluginContext({ settings });
  ctx.fetch = async (input) => {
    ctx.calls.push(input);
    throw err;
  };
  return ctx;
};

const job: HookJob = {
  id: 'j',
  runId: 'r',
  workflowId: 'w',
  workflowName: 'W',
  workflowVersion: 1,
  path: '/a/b.mkv',
  outcome: 'failed',
  reason: 'boom',
  beforeBytes: null,
  afterBytes: null,
  replacedTo: null,
  problems: ['p'],
  dryRun: false,
  jobUrl: null,
} as const;

// The whole webhook URL is the secret: it may be the request's target, and nothing else.
const expectClean = (ctx: ReturnType<typeof fakePluginContext>, results: unknown[]) =>
  assertSecretHygiene(ctx, [SENTINEL, '/services/', 'hooks.slack.com'], results, {
    secretInUrl: true,
    requireCalls: false,
  });

describe('secret hygiene', () => {
  const runCtx = (plug: ReturnType<typeof fakePluginContext>) => ({
    ...fakeHookContext({ plugin: plug }),
    originalPath: '/a/b.mkv',
    newPath: '/a/b.mkv',
    replacedTo: 'recycle' as const,
    beforeBytes: 10,
    afterBytes: 8,
    outcome: 'replaced' as const,
    containerChanged: false,
    problemsSoFar: ['p'],
    jobUrl: null,
    workflowName: 'W',
  });

  it('keeps the webhook url out of everything but the request target', async () => {
    for (const status of [200, 400, 403, 404, 410, 429, 500]) {
      const results: unknown[] = [];
      const t = fakePluginContext({ settings, responses: echoing(status) });
      results.push(await runTest(integration, t));
      const r = fakePluginContext({ settings, responses: echoing(status) });
      results.push(await notify.run?.(runCtx(r), notify.settings.parse({})));
      const h = fakePluginContext({ settings, responses: echoing(status) });
      await hooks.onJobFailed?.(h, job);
      for (const c of [t, r, h]) {
        expect(c.calls.length).toBeGreaterThan(0);
        for (const call of c.calls) expect(call.url).toBe(HOOK);
        expectClean(c, results);
      }
    }
  });

  it('keeps it out of errors from the fetch layer', async () => {
    for (const err of [
      new FetchFailed(`failed ${HOOK}`),
      new FetchTimeout(`timeout ${HOOK}`),
      new FetchRateLimited(`limited ${HOOK}`),
      new Error(`weird ${HOOK}`),
    ]) {
      const results: unknown[] = [];
      const t = failing(err);
      // A programming error (not a fetch failure) is not turned into "unreachable": it propagates.
      if (err.name === 'Error') await expect(runTest(integration, t)).rejects.toBe(err);
      else results.push(await runTest(integration, t));
      const r = failing(err);
      results.push(await notify.run?.(runCtx(r), notify.settings.parse({})));
      const h = failing(err);
      await hooks.onJobFailed?.(h, job);
      for (const c of [t, r, h]) expectClean(c, results);
    }
  });

  it('a bad-shape url is never echoed', async () => {
    const bad = `https://example.com/${SENTINEL}`;
    const ctx = fakePluginContext({ settings: { webhookUrl: bad } });
    const r = await runTest(integration, ctx);
    expect(JSON.stringify(r)).not.toContain(SENTINEL);
    expect(ctx.calls).toHaveLength(0);
  });

  it('marks only webhookUrl as a secret field and no node setting as secret', () => {
    const meta = integrationMetadata(integration);
    expect(secretPaths(meta.settingsSchema)).toEqual(['webhookUrl']);
    expect(secretPaths(nodeMetadata(notify).settingsSchema)).toEqual([]);
    const m = pluginManifest(plugin);
    expect(m.integration).toBe('slack');
    expect(m.hooks).toEqual(['onJobFailed']);
    expect(m.nodes).toEqual(['slack:notify']);
  });
});
