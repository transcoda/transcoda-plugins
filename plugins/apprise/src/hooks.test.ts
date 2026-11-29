import { describe, expect, it } from 'vitest';
import plugin, { hooks } from './index.ts';
import { HOOK_TIMEOUT_MS } from './send.ts';
import { bodyOf, ctxWith, job, KEY, SERVER, stateful, stateless, withKey } from './test-util.ts';

describe('onJobFailed', () => {
  it('is the only hook', () => {
    expect(Object.keys(plugin.hooks ?? {})).toEqual(['onJobFailed']);
  });

  it('makes no call when notifyOnFailed is off or unset', async () => {
    for (const settings of [{ notifyOnFailed: false }, {}]) {
      const ctx = ctxWith(settings);
      await hooks.onJobFailed?.(ctx, job);
      expect(ctx.calls).toHaveLength(0);
    }
  });

  it('makes no call for a dry run', async () => {
    const ctx = ctxWith({ notifyOnFailed: true });
    await hooks.onJobFailed?.(ctx, { ...job, dryRun: true });
    expect(ctx.calls).toHaveLength(0);
  });

  it('sends a failure with the reason and the job link, within the hook time limit', async () => {
    const ctx = ctxWith({ notifyOnFailed: true });
    await hooks.onJobFailed?.(ctx, job);
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0]?.url).toBe(`${SERVER}/notify/`);
    expect(ctx.calls[0]?.timeoutMs).toBe(HOOK_TIMEOUT_MS);
    const body = bodyOf(ctx);
    expect(body.type).toBe('failure');
    expect(body.title).toBe('Transcoda: job failed');
    expect(body.body).toContain('Reason: ffmpeg exited 1');
    expect(body.body.endsWith('\nhttps://transcoda.example/jobs/j1')).toBe(true);
  });

  it('uses the failed-job tag with a configuration key', async () => {
    const ctx = ctxWith({ ...withKey, notifyOnFailed: true, failedTag: 'admins' }, [stateful()]);
    await hooks.onJobFailed?.(ctx, job);
    expect(ctx.calls[0]?.url).toBe(`${SERVER}/notify/${KEY}`);
    expect(bodyOf(ctx).tag).toBe('admins');
  });

  it('throws the readable failure so the host logs it', async () => {
    const ctx = ctxWith({ notifyOnFailed: true }, [stateless(424)]);
    await expect(hooks.onJobFailed?.(ctx, job)).rejects.toThrow(
      'Apprise could not deliver to one or more services',
    );
  });
});
