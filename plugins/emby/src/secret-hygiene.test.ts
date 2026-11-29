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
import { AUTH, BASE, embyFixture, KEY, runCtx, settings } from './test-util.ts';

const replaced = { originalPath: '/data/a.mkv', newPath: '/data/a.mkv' };
const moved = { originalPath: '/data/a.avi', newPath: '/data/a.mkv' };

describe('secret hygiene', () => {
  it('keeps the key inside auth on success and on every failure', async () => {
    const ctx = fakePluginContext({
      settings,
      responses: [
        { match: { url: `${BASE}/System/Info` }, body: embyFixture('system-info') },
        {
          match: { url: `${BASE}/Library/VirtualFolders/Query` },
          body: embyFixture('virtual-folders'),
        },
        { match: { url: `${BASE}/System/Info` }, status: 401 },
        { match: { url: `${BASE}/System/Info` }, status: 500 },
        { match: { url: `${BASE}/Library/Media/Updated` }, status: 204 },
        { match: { url: `${BASE}/Library/VirtualFolders/Query` }, status: 401 },
        { match: { url: `${BASE}/Library/Media/Updated` }, status: 500 },
        { match: { url: `${BASE}/Library/Refresh` }, status: 204 },
      ],
    });
    const outputs: unknown[] = [];
    outputs.push(await runTest(integration, ctx));
    outputs.push(await runTest(integration, ctx));
    outputs.push(await runTest(integration, ctx));
    outputs.push(await runTest(integration, ctx)); // unscripted: unreachable
    const base = fakeHookContext({ plugin: ctx });
    outputs.push(await runFinish(refresh, { ...base, model: {} as never }, {}));
    outputs.push(await runFinishRun(refresh, runCtx(ctx, replaced), {}));
    outputs.push(await runFinishRun(refresh, runCtx(ctx, moved), {}));
    outputs.push(await runFinishRun(refresh, runCtx(ctx, moved), { scope: 'library' }));
    outputs.push(await runFinishRun(refresh, runCtx(ctx, moved), {})); // unscripted
    expect(outputs.map((o) => JSON.stringify(o)).join('\n')).toMatch(/rejected the API key/);
    assertSecretHygiene(ctx, KEY, outputs, { auth: AUTH });
  });

  it('keeps the key out of thrown fetch errors', async () => {
    const ctx = fakePluginContext({ settings });
    ctx.fetch = async (input) => {
      ctx.calls.push(input);
      throw new FetchRefused('connection refused');
    };
    const out = [
      await runTest(integration, ctx),
      await runFinishRun(refresh, runCtx(ctx, replaced), {}),
    ];
    assertSecretHygiene(ctx, KEY, out, { auth: AUTH });
  });

  it('declares no hooks', () => {
    expect(plugin.hooks).toBeUndefined();
  });
});
