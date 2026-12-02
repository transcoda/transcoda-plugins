// The plugin against real ntfy answers, once per line in fixtures/versions.json. `pnpm record
// ntfy` runs these same cases against an ntfy server with access control on and saves what it
// answered (docs/recording.md); a normal run replays those answers and fails on any request they
// lack.
import { serviceLines } from '@transcoda/plugin-test-utils/replay';
import { runFinishRun, runTest } from '@transcoda/sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import { hooks } from './index.ts';
import { integration } from './integration.ts';
import { notify } from './notify.ts';
import { job, runContext } from './test-util.ts';

// The topics (scripts/record/services/ntfy.mjs): only the recorder's token may publish to the
// protected one; anyone may publish to the open one.
const PROTECTED = 'transcoda-jobs';
const OPEN = 'transcoda-open';
const PATH = '/data/shows/The Larchwood Files/Season 01/The Larchwood Files - S01E01.mkv';
const NOTIFY = { topic: PROTECTED, title: 'Transcoda: {{workflow}}', priority: 3, tags: [] };

const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'ntfy');

describe.each(lines)('$label', (line) => {
  const token = () => ({ token: line.settings.apiKey });

  it('the connection test finds a healthy server', async () => {
    const c = line.case('integration-test');
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `ntfy at ${new URL(line.settings.url).origin} is healthy`,
    });
  });

  it('publishes a finished job to a protected topic with the token', async () => {
    const c = line.case('notify', { settings: token() });
    const r = await runFinishRun(
      notify,
      runContext(c.ctx, { newPath: PATH, workflowName: 'Shrink' }),
      NOTIFY,
    );
    c.done();
    expect(r).toEqual({ ok: true, message: `sent to ${PROTECTED}` });
  });

  it('publishes a result waiting for approval', async () => {
    // The message says how long until the result expires: a fixed clock keeps the body the same
    // on every run. Only Date is faked, so the publish's timeout stays real while recording.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T02:00:00.000Z'));
    const c = line.case('notify-waiting', { settings: token() });
    const r = await runFinishRun(
      notify,
      runContext(c.ctx, {
        newPath: PATH,
        workflowName: 'Shrink',
        outcome: 'waiting',
        approval: { expiresAt: '2026-12-03T10:00:00.000Z', reminder: false },
      }),
      NOTIFY,
    ).finally(() => vi.useRealTimers());
    c.done();
    expect(r).toEqual({ ok: true, message: `sent to ${PROTECTED}` });
  });

  it('publishes to an open topic without a token', async () => {
    const c = line.case('notify-open');
    const r = await runFinishRun(notify, runContext(c.ctx, { newPath: PATH }), {
      ...NOTIFY,
      topic: OPEN,
    });
    c.done();
    expect(r).toEqual({ ok: true, message: `sent to ${OPEN}` });
  });

  it('reports a wrong token', async () => {
    const c = line.case('wrong-token', { settings: { token: 'not-the-token' } });
    const r = await runFinishRun(notify, runContext(c.ctx, { newPath: PATH }), NOTIFY);
    c.done();
    expect(r).toEqual({
      ok: false,
      retryable: false,
      message: `ntfy rejected the token for ${PROTECTED}`,
    });
  });

  it('reports a protected topic published to without a token', async () => {
    const c = line.case('no-token');
    const r = await runFinishRun(notify, runContext(c.ctx, { newPath: PATH }), NOTIFY);
    c.done();
    expect(r).toEqual({
      ok: false,
      retryable: false,
      message: `ntfy rejected the token for ${PROTECTED}`,
    });
  });

  it('publishes a failed job from the hook', async () => {
    const c = line.case('job-failed', {
      settings: { ...token(), notifyOnFailed: true, failedTopic: PROTECTED },
    });
    await hooks.onJobFailed?.(c.ctx, { ...job, path: PATH });
    c.done();
    expect(c.ctx.calls).toHaveLength(1);
  });
});
