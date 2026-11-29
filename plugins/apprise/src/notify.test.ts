import { definePlugin, FetchFailed, FetchRateLimited, nodeMetadata } from '@transcoda/sdk';
import { runFinish, runFinishRun } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { notify } from './notify.ts';
import { RUN_TIMEOUT_MS } from './send.ts';
import {
  bodyOf,
  ctxWith,
  KEY,
  runContext,
  SERVER,
  stateful,
  stateless,
  throwing,
  URLS,
  withKey,
} from './test-util.ts';

const run = (ctx: ReturnType<typeof ctxWith>, over = {}, settings = {}) =>
  runFinishRun(notify, runContext(ctx, over), settings);

describe('apprise:notify finish', () => {
  it('declares one optional plugin action and makes no request', async () => {
    const ctx = ctxWith();
    const res = await runFinish(notify, { ...runContext(ctx), model: undefined as never }, {});
    expect(res.actions).toEqual([
      { kind: 'plugin', description: 'notify through Apprise', required: false },
    ]);
    expect(res.reason).toBe('notify after the write');
    expect(ctx.calls).toHaveLength(0);
  });

  it('is a notify-phase finish node with a run hook', () => {
    const meta = nodeMetadata(notify);
    expect(meta.finishPhase).toBe('notify');
    expect(meta.hooks).toContain('run');
    expect(() =>
      definePlugin({ name: 'apprise', version: '1.0.0', sdk: '^1', nodes: [notify] }),
    ).not.toThrow();
  });

  it('defaults its settings and refuses a tag with odd characters', () => {
    expect(notify.settings.parse({})).toEqual({
      title: 'Transcoda: {{workflow}}',
      events: 'done',
      tag: '',
    });
    expect(notify.settings.parse({ tag: 'tv, admins+night' }).tag).toBe('tv, admins+night');
    expect(() => notify.settings.parse({ tag: 'a;b' })).toThrow();
  });
});

describe('apprise:notify run, Apprise URLs (stateless)', () => {
  it('posts the URLs unchanged with a text body to /notify/', async () => {
    const ctx = ctxWith();
    const res = await run(ctx, { jobUrl: 'https://transcoda.example/jobs/j1' });
    expect(res).toEqual({ ok: true, message: 'sent through Apprise' });
    expect(ctx.calls).toHaveLength(1);
    const call = ctx.calls[0];
    expect(call?.url).toBe(`${SERVER}/notify/`);
    expect(call?.method).toBe('POST');
    expect(call?.timeoutMs).toBe(RUN_TIMEOUT_MS);
    expect(call?.auth).toBeUndefined();
    expect(call?.body).toEqual({
      urls: URLS,
      title: 'Transcoda: job',
      body: 'S01E01.mkv\nreplaced · 1.2 GB → 0.9 GB (−25 %)\nhttps://transcoda.example/jobs/j1',
      type: 'success',
      format: 'text',
    });
  });

  it('never sends a tag with Apprise URLs', async () => {
    const ctx = ctxWith();
    await run(ctx, {}, { tag: 'tv' });
    expect(bodyOf(ctx)).not.toHaveProperty('tag');
  });

  it('renders the title placeholders and uses the workflow name', async () => {
    const ctx = ctxWith();
    await run(ctx, { workflowName: 'Shrink' }, { title: '{{workflow}}: {{file}} {{outcome}}' });
    expect(bodyOf(ctx).title).toBe('Shrink: S01E01.mkv replaced');
  });

  it('a job with problems is a warning and lists them', async () => {
    const ctx = ctxWith();
    await run(ctx, { problemsSoFar: ['Sonarr rescan timed out'] });
    const body = bodyOf(ctx);
    expect(body.type).toBe('warning');
    expect(body.body).toContain('replaced · needs attention');
    expect(body.body).toContain('Problems:\nSonarr rescan timed out');
  });

  it('a kept original (size gate) is reported as kept', async () => {
    const ctx = ctxWith();
    await run(ctx, { outcome: 'kept' });
    expect(bodyOf(ctx).body.split('\n')[1]).toMatch(/^kept · /);
  });
});

describe('apprise:notify run, configuration key (stateful)', () => {
  it('posts to /notify/<key> with the tag and no URLs', async () => {
    const ctx = ctxWith(withKey, [stateful()]);
    const res = await run(ctx, {}, { tag: 'tv admins' });
    expect(res.ok).toBe(true);
    expect(ctx.calls[0]?.url).toBe(`${SERVER}/notify/${KEY}`);
    const body = bodyOf(ctx);
    expect(body).not.toHaveProperty('urls');
    expect(body.tag).toBe('tv admins');
  });

  it('leaves the tag out when none is set (Apprise then notifies untagged URLs)', async () => {
    const ctx = ctxWith(withKey, [stateful()]);
    await run(ctx);
    expect(bodyOf(ctx)).not.toHaveProperty('tag');
  });

  it('a 204 means nothing was sent: no configuration or no URL for the tag', async () => {
    const ctx = ctxWith(withKey, [stateful(204)]);
    expect(await run(ctx, {}, { tag: 'nobody' })).toEqual({
      ok: false,
      retryable: false,
      message: 'Apprise sent nothing: no configuration under this key, or no URL matches the tag',
    });
  });
});

describe('events (a user must never miss a job that needs attention)', () => {
  it('problems-only skips a clean job', async () => {
    const ctx = ctxWith();
    expect(await run(ctx, {}, { events: 'problems-only' })).toEqual({
      ok: true,
      message: 'no problems; nothing sent',
    });
    expect(ctx.calls).toHaveLength(0);
  });

  it('problems-only sends a job with problems', async () => {
    const ctx = ctxWith();
    await run(ctx, { problemsSoFar: ['p1'] }, { events: 'problems-only' });
    expect(ctx.calls).toHaveLength(1);
  });

  it('problems-only ignores blank problems', async () => {
    const ctx = ctxWith();
    await run(ctx, { problemsSoFar: ['  '] }, { events: 'problems-only' });
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('waiting for approval', () => {
  const approval = { expiresAt: '2099-01-08T00:00:00.000Z', reminder: false };

  it('is sent under problems-only too, as a warning that names the job page', async () => {
    const ctx = ctxWith();
    const res = await run(
      ctx,
      { outcome: 'waiting', approval, jobUrl: 'https://transcoda.example/jobs/j1' },
      { events: 'problems-only', title: '{{file}}: {{outcome}}' },
    );
    expect(res.ok).toBe(true);
    const body = bodyOf(ctx);
    expect(body.type).toBe('warning');
    expect(body.title).toBe('S01E01.mkv: waiting for approval');
    const lines = body.body.split('\n');
    expect(lines[0]).toBe('Waiting for your approval');
    expect(lines).toContain(
      'Approve or reject it on the job page: https://transcoda.example/jobs/j1',
    );
    expect(body.body).toContain('Expires 2099-01-08 00:00 UTC');
  });

  it('says "still waiting" for the reminder', async () => {
    const ctx = ctxWith();
    await run(ctx, { outcome: 'waiting', approval: { ...approval, reminder: true } });
    expect(bodyOf(ctx).title).toBe('Transcoda: job');
    expect(bodyOf(ctx).body.startsWith('Still waiting for your approval')).toBe(true);
  });

  it('works without approval details (an older core)', async () => {
    const ctx = ctxWith();
    await run(ctx, { outcome: 'waiting', approval: null });
    expect(bodyOf(ctx).body).not.toContain('Expires');
  });
});

describe('failures are a readable ok:false', () => {
  it.each([
    [400, 'Apprise refused the request; check the Apprise URLs'],
    [401, 'Apprise refused access'],
    [404, 'No Apprise API at this address'],
    [424, 'Apprise could not deliver to one or more services'],
    [429, 'Apprise rate limited'],
    [500, 'Apprise answered 500'],
  ])('%i', async (status, message) => {
    const ctx = ctxWith({}, [stateless(status, `failed: ${URLS}`)]);
    expect(await run(ctx)).toEqual({ ok: false, retryable: false, message });
  });

  it('a timeout may be retried; refused, failed and rate limited may not', async () => {
    expect(await run(throwing())).toEqual({
      ok: false,
      retryable: true,
      message: 'Apprise unreachable: timeout',
    });
    expect(await run(throwing({}, new FetchFailed('x')))).toEqual({
      ok: false,
      retryable: false,
      message: 'Apprise unreachable: failed',
    });
    expect(await run(throwing({}, new FetchRateLimited('x')))).toEqual({
      ok: false,
      retryable: false,
      message: 'Apprise rate limited',
    });
  });

  it('a programming error is not turned into "unreachable"', async () => {
    const err = new Error('bug');
    await expect(run(throwing({}, err))).rejects.toBe(err);
  });

  it('settings it cannot send with fail without a request', async () => {
    const ctx = ctxWith({ urls: '' }, []);
    expect(await run(ctx)).toEqual({
      ok: false,
      retryable: false,
      message: 'Fill in Apprise URLs or a configuration key',
    });
    expect(ctx.calls).toHaveLength(0);
  });
});
