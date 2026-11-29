import { assertSecretHygiene } from '@transcoda/plugin-test-utils';
import { FetchRefused } from '@transcoda/sdk';
import {
  fakeHookContext,
  fakePluginContext,
  runFinish,
  runFinishRun,
  runTest,
} from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import plugin from './index.ts';
import { integration } from './integration.ts';
import { refresh } from './refresh.ts';
import { AUTH, BASE, KEY, plexFixture, runCtx, settings } from './test-util.ts';

const MAPPINGS = [{ local: '/data/shows', remote: '/tv' }];
const episode = { originalPath: '/data/shows/A/a.mkv', newPath: '/data/shows/A/a.mkv' };
const IDENTITY = { match: { url: `${BASE}/identity` }, body: plexFixture('identity') };
const SECTIONS = { match: { url: `${BASE}/library/sections/all` }, body: plexFixture('sections') };
const SCAN = { match: { url: /\/library\/sections\/1\/refresh/ } };

describe('secret hygiene', () => {
  it('keeps the token inside auth on success and on every failure', async () => {
    const ctx = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [
        IDENTITY,
        SECTIONS,
        IDENTITY,
        { ...SECTIONS, status: 401 },
        { ...IDENTITY, status: 500 },
        SECTIONS,
        { ...SCAN, status: 200 },
        SECTIONS,
        { ...SCAN, status: 401 },
        SECTIONS,
        { ...SCAN, status: 500 },
        { ...SECTIONS, status: 500 },
      ],
    });
    const outputs: unknown[] = [];
    for (let i = 0; i < 4; i++) outputs.push(await runTest(integration, ctx)); // last: unreachable
    const base = fakeHookContext({ plugin: ctx });
    outputs.push(await runFinish(refresh, { ...base, model: {} as never }, {}));
    for (let i = 0; i < 5; i++) outputs.push(await runFinishRun(refresh, runCtx(ctx, episode), {}));
    expect(JSON.stringify(outputs)).toMatch(/rejected the token/);
    // /identity is the one request sent without the token.
    const authed = ctx.calls.filter((c) => !c.url.endsWith('/identity'));
    assertSecretHygiene({ calls: authed, logs: ctx.logs }, KEY, outputs, { auth: AUTH });
    assertSecretHygiene(ctx, KEY, outputs);
  });

  it('keeps the token out of thrown fetch errors', async () => {
    const ctx = fakePluginContext({ settings, mappings: MAPPINGS });
    ctx.fetch = async (input) => {
      ctx.calls.push(input);
      throw new FetchRefused('connection refused');
    };
    const out = [
      await runTest(integration, ctx),
      await runFinishRun(refresh, runCtx(ctx, episode), {}),
    ];
    assertSecretHygiene(ctx, KEY, out);
  });

  it('declares no hooks', () => {
    expect(plugin.hooks).toBeUndefined();
  });
});
