import { FetchRateLimited, FetchTimeout } from '@transcoda/sdk';
import {
  fakeHookContext,
  fakePluginContext,
  runFinish,
  type runFinishRun,
  type ScriptedResponse,
} from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import type { Block, Mrkdwn, SlackMessage } from './blocks.ts';
import { notify } from './notify.ts';

const HOOK = 'https://hooks.slack.com/services/T0000EXAMPLE/B0000EXAMPLE/tokEN123';
const settings = { webhookUrl: HOOK, notifyOnFailed: false };

function runCtx(
  responses: ScriptedResponse[],
  over: Partial<Parameters<typeof runFinishRun>[1]> = {},
) {
  const plugin = fakePluginContext({ settings, responses });
  const ctx = {
    ...fakeHookContext({ plugin }),
    originalPath: '/data/shows/Example Show/S01E01.mkv',
    newPath: '/data/shows/Example Show/S01E01.mkv',
    replacedTo: 'recycle' as const,
    beforeBytes: 1_200_000_000,
    afterBytes: 900_000_000,
    outcome: 'replaced' as const,
    containerChanged: false,
    problemsSoFar: [] as string[],
    jobUrl: null as string | null,
    // Empty = no name (an older core): the plugin falls back to its default title.
    workflowName: '',
    ...over,
  };
  return { ctx, plugin };
}
const post = (r: Partial<ScriptedResponse> = {}): ScriptedResponse => ({
  match: { url: HOOK, method: 'POST' },
  status: 200,
  body: 'ok',
  ...r,
});
const bodyOf = (plugin: { calls: Array<{ body?: unknown }> }, i = 0) =>
  plugin.calls[i]?.body as unknown as SlackMessage;
const headerOf = (m: SlackMessage) => (m.blocks[0] as Extract<Block, { type: 'header' }>).text.text;
const fileSection = (m: SlackMessage) => m.blocks[1] as Extract<Block, { type: 'section' }>;
const texts = (m: SlackMessage) =>
  m.blocks.flatMap((b) =>
    b.type === 'header'
      ? [b.text.text]
      : b.type === 'section'
        ? [b.text.text, ...(b.fields ?? []).map((f: Mrkdwn) => f.text)]
        : b.elements.map((e) => e.text),
  );

describe('slack:notify finish', () => {
  it('declares one optional plugin action', async () => {
    const r = await runFinish(notify, fakeHookContext() as never, {});
    expect(r).toEqual({
      actions: [{ kind: 'plugin', description: 'post to Slack', required: false }],
      reason: 'notify after the write',
    });
    expect(notify.finishPhase).toBe('notify');
    expect(notify.outputs).toEqual([]);
  });
});

describe('slack:notify run', () => {
  const go = (c: ReturnType<typeof runCtx>['ctx'], s: unknown = {}) =>
    notify.run?.(c, notify.settings.parse(s));

  it('posts Block Kit with the file, result and size, and no mention by default', async () => {
    const { ctx, plugin } = runCtx([post()]);
    expect(await go(ctx)).toEqual({ ok: true, message: 'posted to Slack' });
    const body = bodyOf(plugin);
    expect(headerOf(body)).toBe('Transcoda');
    expect(fileSection(body)).toEqual({
      type: 'section',
      text: { type: 'mrkdwn', text: 'S01E01.mkv', verbatim: true },
      fields: [
        { type: 'mrkdwn', text: '*Result*\nreplaced', verbatim: true },
        { type: 'mrkdwn', text: '*Size*\n1.2 GB → 0.9 GB (−25 %)', verbatim: true },
      ],
    });
    expect(body.text).toBe('Transcoda: replaced, S01E01.mkv');
    expect(body.blocks).toHaveLength(2);
    expect(plugin.calls[0]).toMatchObject({ method: 'POST', timeoutMs: 70_000, accept: 'text' });
    expect(Object.keys(body).sort()).toEqual(['blocks', 'text']);
  });

  it('mentions the member or group only when the job needs attention', async () => {
    const group = runCtx([post()], { problemsSoFar: ['x'] });
    await go(group.ctx, { mentionId: 'S0EXAMPLE1' });
    expect(fileSection(bodyOf(group.plugin)).text.text).toBe('<!subteam^S0EXAMPLE1> S01E01.mkv');
    expect(bodyOf(group.plugin).text.startsWith('<!subteam^S0EXAMPLE1> ')).toBe(true);
    const member = runCtx([post()], { problemsSoFar: ['x'] });
    await go(member.ctx, { mentionId: 'U0EXAMPLE2' });
    expect(fileSection(bodyOf(member.plugin)).text.text).toBe('<@U0EXAMPLE2> S01E01.mkv');
    const clean = runCtx([post()]);
    await go(clean.ctx, { mentionId: 'U0EXAMPLE2' });
    expect(JSON.stringify(bodyOf(clean.plugin))).not.toContain('U0EXAMPLE2');
  });

  it('refuses a mention that is not a Slack id', () => {
    for (const bad of ['here', '<!channel>', 'u123', 'C0EXAMPLE', 'U1']) {
      expect(notify.settings.safeParse({ mentionId: bad }).success, bad).toBe(false);
    }
  });

  it('puts the problems in their own section', async () => {
    const { ctx, plugin } = runCtx([post()], { problemsSoFar: ['subtitle dropped'] });
    await go(ctx);
    expect(bodyOf(plugin).blocks).toContainEqual({
      type: 'section',
      text: { type: 'mrkdwn', text: '*Needs attention*\nsubtitle dropped', verbatim: true },
    });
  });

  it('escapes what comes from the job, so a file name cannot ping a channel', async () => {
    const { ctx, plugin } = runCtx([post()], {
      newPath: '/x/<!channel> & <@U0EXAMPLE3> *bold*.mkv',
      problemsSoFar: ['<!here>'],
    });
    await go(ctx);
    const all = texts(bodyOf(plugin)).join('\n') + bodyOf(plugin).text;
    expect(all).not.toContain('<!');
    expect(all).not.toContain('<@');
    expect(fileSection(bodyOf(plugin)).text.text).toBe(
      '&lt;!channel&gt; &amp; &lt;@U0EXAMPLE3&gt; *bold*.mkv',
    );
    expect(fileSection(bodyOf(plugin)).text.verbatim).toBe(true);
  });

  it('events=problems-only skips a clean job but sends one with problems; done always sends', async () => {
    const skip = runCtx([]);
    expect(await go(skip.ctx, { events: 'problems-only' })).toMatchObject({ ok: true });
    expect(skip.plugin.calls).toHaveLength(0);
    const send = runCtx([post()], { problemsSoFar: ['x'] });
    await go(send.ctx, { events: 'problems-only' });
    expect(send.plugin.calls).toHaveLength(1);
    const doneClean = runCtx([post()]);
    await go(doneClean.ctx, { events: 'done' });
    expect(doneClean.plugin.calls).toHaveLength(1);
  });

  it('does not retry a 429 itself (the host proxy already did) and is rate-limit worded', async () => {
    const { ctx, plugin } = runCtx([
      post({ status: 429, body: 'rate_limited', headers: { 'retry-after': '1' } }),
      post(),
    ]);
    const r = await go(ctx);
    expect(r).toEqual({ ok: false, message: 'Slack rate limit; try again later' });
    expect(plugin.calls).toHaveLength(1);
    expect(JSON.stringify(r)).not.toContain('hooks.slack.com');
  });

  it('maps FetchRateLimited (a second 429 at the proxy) to the same message', async () => {
    const { ctx, plugin } = runCtx([]);
    plugin.fetch = async () => {
      throw new FetchRateLimited(`rate limited ${HOOK}`);
    };
    expect(await go(ctx)).toEqual({ ok: false, message: 'Slack rate limit; try again later' });
  });

  it('answers 4xx and 5xx readably', async () => {
    const cases: [number, string, string][] = [
      [403, 'invalid_token', 'Slack does not know this webhook'],
      [404, 'no_service', 'Slack does not know this webhook'],
      [410, 'channel_is_archived', "The webhook's Slack channel is archived"],
      [400, 'invalid_blocks', 'Slack refused the message (invalid_blocks)'],
      [400, '', 'Slack refused the message'],
      [500, 'rollup_error', 'Slack answered 500 (rollup_error)'],
      [503, '<html>down</html>', 'Slack answered 503'],
    ];
    for (const [status, body, message] of cases) {
      const { ctx } = runCtx([post({ status, body })]);
      expect(await go(ctx)).toEqual({ ok: false, message });
    }
  });

  it('maps fetch errors, retryable only on timeout, never echoing the url', async () => {
    const t = runCtx([]);
    t.plugin.fetch = async () => {
      throw new FetchTimeout(`timeout ${HOOK}`);
    };
    expect(await go(t.ctx)).toEqual({
      ok: false,
      retryable: true,
      message: 'Slack unreachable: timeout',
    });
    const f = runCtx([]);
    expect(await go(f.ctx)).toEqual({
      ok: false,
      retryable: false,
      message: 'Slack unreachable: failed',
    });
  });

  it('titles the message with the workflow name and links the job', async () => {
    const { ctx, plugin } = runCtx([post()], {
      workflowName: 'Shrink shows',
      jobUrl: 'https://t.example/jobs/9?a=1&b=2',
    });
    await go(ctx);
    const body = bodyOf(plugin);
    expect(headerOf(body)).toBe('Shrink shows');
    expect(body.blocks.at(-1)).toEqual({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: '<https://t.example/jobs/9?a=1&amp;b=2|Open the job in Transcoda>',
          verbatim: true,
        },
      ],
    });
  });

  it('treats an outcome it does not know as text, and a missing one as finished', async () => {
    const odd = runCtx([post()], { outcome: 'frobnicated' as never });
    await go(odd.ctx);
    expect(fileSection(bodyOf(odd.plugin)).fields?.[0]?.text).toBe('*Result*\nfrobnicated');
    const none = runCtx([post()], { outcome: undefined as never });
    await go(none.ctx);
    expect(fileSection(bodyOf(none.plugin)).fields?.[0]?.text).toBe('*Result*\nfinished');
  });
});

describe('slack:notify run behind Approval Waiting', () => {
  const go = (c: ReturnType<typeof runCtx>['ctx'], s: unknown = {}) =>
    notify.run?.(c, notify.settings.parse(s));
  const EXPIRES = '2026-01-08T00:00:00.000Z';
  const SECONDS = Date.parse(EXPIRES) / 1000;
  const waiting = (over: Partial<Parameters<typeof runFinishRun>[1]> = {}) =>
    runCtx([post()], {
      outcome: 'waiting' as const,
      replacedTo: null,
      approval: { expiresAt: EXPIRES, reminder: false },
      jobUrl: 'https://t.example/jobs/9',
      workflowName: 'Shrink shows',
      ...over,
    });

  it('says the result waits, with the file, sizes, deadline and job link', async () => {
    const { ctx, plugin } = waiting();
    expect(await go(ctx)).toEqual({ ok: true, message: 'posted to Slack' });
    const body = bodyOf(plugin);
    expect(headerOf(body)).toBe('Waiting for your approval');
    expect(fileSection(body).text.text).toBe('S01E01.mkv');
    expect(fileSection(body).fields?.map((f) => f.text)).toEqual([
      '*Workflow*\nShrink shows',
      '*Size*\n1.2 GB → 0.9 GB (−25 %)',
      `*Expires*\n<!date^${SECONDS}^{date_short_pretty} at {time}|2026-01-08 00:00 UTC>`,
    ]);
    expect(body.blocks.at(-1)).toEqual({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: 'Approve or reject it on the <https://t.example/jobs/9|job page>. With no answer by the deadline, the original is kept.',
          verbatim: true,
        },
      ],
    });
    expect(body.text).toBe('Waiting for your approval: S01E01.mkv');
  });

  it('titles the reminder "Still waiting"', async () => {
    const { ctx, plugin } = waiting({ approval: { expiresAt: EXPIRES, reminder: true } });
    await go(ctx);
    expect(headerOf(bodyOf(plugin))).toBe('Still waiting for your approval');
  });

  it('without a public URL, sends no link and says where to answer', async () => {
    const { ctx, plugin } = waiting({ jobUrl: null });
    await go(ctx);
    const body = bodyOf(plugin);
    expect(JSON.stringify(body)).not.toContain('https://');
    expect(texts(body)).toContain(
      'Approve or reject it on its job page in Transcoda. With no answer by the deadline, the original is kept.',
    );
  });

  it('still posts when the approval details are missing or the date is unreadable', async () => {
    for (const approval of [null, undefined, { expiresAt: 'soon', reminder: 'yes' }]) {
      const { ctx, plugin } = waiting({ approval: approval as never });
      expect(await go(ctx)).toEqual({ ok: true, message: 'posted to Slack' });
      const body = bodyOf(plugin);
      expect(headerOf(body)).toBe('Waiting for your approval');
      expect(texts(body).some((t) => t.startsWith('*Expires*'))).toBe(false);
      expect(texts(body).join(' ')).not.toContain('deadline');
    }
  });

  it('sends under problems-only too, and mentions: a person has to act', async () => {
    const { ctx, plugin } = waiting();
    expect(await go(ctx, { events: 'problems-only', mentionId: 'S0EXAMPLE1' })).toEqual({
      ok: true,
      message: 'posted to Slack',
    });
    expect(plugin.calls).toHaveLength(1);
    expect(fileSection(bodyOf(plugin)).text.text).toBe('<!subteam^S0EXAMPLE1> S01E01.mkv');
  });

  it('lists problems from earlier steps', async () => {
    const { ctx, plugin } = waiting({ problemsSoFar: ['subtitle dropped'] });
    await go(ctx);
    expect(texts(bodyOf(plugin))).toContain('*Needs attention*\nsubtitle dropped');
  });
});
