import type { HookJob } from '@transcoda/sdk';
import { fakePluginContext, type ScriptedResponse } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import type { SlackMessage } from './blocks.ts';
import { hooks } from './index.ts';

const HOOK = 'https://hooks.slack.com/services/T0000EXAMPLE/B0000EXAMPLE/tokEN123';
const job: HookJob = {
  id: 'j1',
  runId: 'r1',
  workflowId: 'w1',
  workflowName: 'Shrink shows',
  workflowVersion: 1,
  path: '/data/shows/Example Show/S01E01.mkv',
  outcome: 'failed',
  reason: 'ffmpeg exited 1',
  beforeBytes: null,
  afterBytes: null,
  replacedTo: null,
  problems: [],
  dryRun: false,
  jobUrl: null,
};
const post = (r: Partial<ScriptedResponse> = {}): ScriptedResponse => ({
  match: { url: HOOK, method: 'POST' },
  status: 200,
  body: 'ok',
  ...r,
});

describe('onJobFailed', () => {
  it('does nothing unless notifyOnFailed is on', async () => {
    const ctx = fakePluginContext({ settings: { webhookUrl: HOOK, notifyOnFailed: false } });
    await hooks.onJobFailed?.(ctx, job);
    expect(ctx.calls).toHaveLength(0);
  });

  it('makes no call for a dry run', async () => {
    const ctx = fakePluginContext({
      settings: { webhookUrl: HOOK, notifyOnFailed: true },
      responses: [post()],
    });
    await hooks.onJobFailed?.(ctx, { ...job, dryRun: true });
    expect(ctx.calls).toHaveLength(0);
  });

  it('posts the failed message with the reason and no folders of the path', async () => {
    const ctx = fakePluginContext({
      settings: { webhookUrl: HOOK, notifyOnFailed: true },
      responses: [post()],
    });
    await hooks.onJobFailed?.(ctx, job);
    const body = ctx.calls[0]?.body as unknown as SlackMessage;
    expect(body.blocks[0]).toEqual({
      type: 'header',
      text: { type: 'plain_text', text: 'Shrink shows', emoji: false },
    });
    expect(body.blocks).toContainEqual({
      type: 'section',
      text: { type: 'mrkdwn', text: '*Reason*\nffmpeg exited 1', verbatim: true },
    });
    expect(body.text).toBe('Shrink shows: failed, S01E01.mkv');
    expect(JSON.stringify(body)).not.toContain('/data/shows');
  });

  it('never throws; a failure is logged without the url', async () => {
    const ctx = fakePluginContext({
      settings: { webhookUrl: HOOK, notifyOnFailed: true },
      responses: [post({ status: 500, body: 'rollup_error' })],
    });
    await expect(hooks.onJobFailed?.(ctx, job)).resolves.toBeUndefined();
    expect(ctx.logs.some(([, m]) => m.includes('Slack answered 500'))).toBe(true);
    expect(ctx.logs.every(([, m]) => !m.includes('tokEN123') && !m.includes('/services/'))).toBe(
      true,
    );
    const bare = fakePluginContext({ settings: { webhookUrl: HOOK, notifyOnFailed: true } });
    await expect(hooks.onJobFailed?.(bare, job)).resolves.toBeUndefined();
  });
});
