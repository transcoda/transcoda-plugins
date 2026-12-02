// The plugin against real Apprise API answers, once per line in fixtures/versions.json. `pnpm
// record apprise` runs these same cases against an Apprise API server that delivers to a local
// ntfy server, and saves what Apprise answered (docs/recording.md); a normal run replays those
// answers and fails on any request they lack.
import { serviceLines } from '@transcoda/plugin-test-utils/replay';
import { runFinishRun, runTest } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { hooks } from './index.ts';
import { integration } from './integration.ts';
import { notify } from './notify.ts';
import { job, runContext } from './test-util.ts';

// The targets (scripts/record/services/apprise.mjs): the saved configuration, under the line's
// key, holds two URLs, one tagged "jobs"; DELIVERED reaches the recording's own ntfy server,
// REFUSED a port nothing listens on.
const DELIVERED = 'ntfy://sink:80/transcoda-sink';
const REFUSED = 'json://sink:9/nothing-listens-here';
const PATH = '/data/shows/The Larchwood Files/Season 01/The Larchwood Files - S01E01.mkv';
const NOTIFY = { title: 'Transcoda: {{workflow}}', events: 'done' as const, tag: '' };

const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'apprise');

describe.each(lines)('$label', (line) => {
  const origin = () => new URL(line.settings.url).origin;
  const withKey = { urls: '', configKey: line.settings.apiKey };

  it('the connection test finds a healthy server (Apprise URLs)', async () => {
    const c = line.case('integration-test', { settings: { urls: DELIVERED } });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `Apprise at ${origin()} is healthy; 1 Apprise URL set (each service is checked on the first notification)`,
    });
  });

  it('the connection test counts the URLs of a saved configuration', async () => {
    const c = line.case('integration-test-key', { settings: withKey });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `Apprise at ${origin()} is healthy; the configuration key has 2 URLs`,
    });
  });

  it('the connection test reports a key with no configuration', async () => {
    const c = line.case('integration-test-unknown-key', {
      settings: { urls: '', configKey: 'no-such-key' },
    });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: false,
      kind: 'other',
      message: `Apprise at ${origin()} has no configuration saved under this key`,
    });
  });

  it('notifies through Apprise URLs', async () => {
    const c = line.case('notify', { settings: { urls: DELIVERED } });
    const r = await runFinishRun(
      notify,
      runContext(c.ctx, { newPath: PATH, workflowName: 'Shrink' }),
      NOTIFY,
    );
    c.done();
    expect(r).toEqual({ ok: true, message: 'sent through Apprise' });
  });

  it('notifies the tagged URLs of a saved configuration', async () => {
    const c = line.case('notify-key-tag', { settings: withKey });
    const r = await runFinishRun(notify, runContext(c.ctx, { newPath: PATH }), {
      ...NOTIFY,
      tag: 'jobs',
    });
    c.done();
    expect(r).toEqual({ ok: true, message: 'sent through Apprise' });
  });

  it('reports a service Apprise could not deliver to', async () => {
    const c = line.case('notify-undelivered', { settings: { urls: REFUSED } });
    const r = await runFinishRun(notify, runContext(c.ctx, { newPath: PATH }), NOTIFY);
    c.done();
    expect(r).toEqual({
      ok: false,
      retryable: false,
      message: 'Apprise could not deliver to one or more services',
    });
  });

  it('reports a key with no configuration', async () => {
    const c = line.case('notify-unknown-key', { settings: { urls: '', configKey: 'no-such-key' } });
    const r = await runFinishRun(notify, runContext(c.ctx, { newPath: PATH }), NOTIFY);
    c.done();
    expect(r).toEqual({
      ok: false,
      retryable: false,
      message: 'Apprise has no configuration under this key',
    });
  });

  it('notifies a failed job from the hook', async () => {
    const c = line.case('job-failed', {
      settings: { ...withKey, notifyOnFailed: true, failedTag: 'jobs' },
    });
    await hooks.onJobFailed?.(c.ctx, { ...job, path: PATH });
    c.done();
    expect(c.ctx.calls).toHaveLength(1);
  });
});
