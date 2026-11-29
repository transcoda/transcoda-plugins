import { defineNode, type FinishRunContext, type FinishRunResult } from '@transcoda/sdk';
import { z } from 'zod';
import { TAG } from './integration.ts';
import { basename, buildMessage, buildWaitingMessage, renderTitle } from './message.ts';
import { RUN_TIMEOUT_MS, send } from './send.ts';

/** The outcome as text; an outcome this plugin does not know is shown as it comes, an empty one as "finished". */
export function outcomeText(outcome: unknown): string {
  return typeof outcome === 'string' && outcome.trim() !== '' ? outcome : 'finished';
}

/** Behind Approval's Waiting (SDK 1.5): when the result expires and whether this is the reminder. */
export function approvalOf(ctx: object): { expiresAt: string | null; reminder: boolean } {
  const approval = (ctx as { approval?: unknown }).approval;
  if (approval === null || typeof approval !== 'object')
    return { expiresAt: null, reminder: false };
  const { expiresAt, reminder } = approval as { expiresAt?: unknown; reminder?: unknown };
  return {
    expiresAt: typeof expiresAt === 'string' ? expiresAt : null,
    reminder: reminder === true,
  };
}

/** The host's workflow name; "job" only for an older core whose run context lacks it. */
function workflowNameOf(ctx: FinishRunContext): string {
  const name = (ctx as { workflowName?: unknown }).workflowName;
  return typeof name === 'string' && name !== '' ? name : 'job';
}

export const notify = defineNode({
  type: 'apprise:notify',
  version: 1,
  kind: 'finish',
  finishPhase: 'notify',
  title: 'Notify (Apprise)',
  description:
    'Sends a notification through Apprise (Telegram, email, Gotify, Pushover, Slack, Matrix and more) when a job is done or a result waits for approval.',
  icon: 'bell',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [],
  settings: z.object({
    title: z
      .string()
      .max(200)
      .default('Transcoda: {{workflow}}')
      .describe('Title; {{workflow}}, {{file}} and {{outcome}} are replaced'),
    events: z
      .enum(['done', 'problems-only'])
      .default('done')
      .describe(
        'Send on every finished job, or only when the job needs attention (a result waiting for approval always does)',
      ),
    tag: z
      .string()
      .regex(TAG)
      .default('')
      .describe(
        'Tag to notify, with a configuration key only (a comma means or, a space means and). Empty: the configuration’s untagged URLs.',
      ),
  }),
  async finish() {
    return {
      actions: [{ kind: 'plugin', description: 'notify through Apprise', required: false }],
      reason: 'notify after the write',
    };
  },
  async run(ctx, settings): Promise<FinishRunResult> {
    const problems = ctx.problemsSoFar.filter((p) => p.trim() !== '');
    // A result waiting for approval needs a person, so it is sent under problems-only too.
    const waiting = ctx.outcome === 'waiting';
    if (settings.events === 'problems-only' && !waiting && problems.length === 0) {
      return { ok: true, message: 'no problems; nothing sent' };
    }
    const workflow = workflowNameOf(ctx);
    const file = basename(ctx.newPath);
    let outcome: string;
    let body: string;
    if (waiting) {
      const approval = approvalOf(ctx);
      outcome = approval.reminder ? 'still waiting for approval' : 'waiting for approval';
      body = buildWaitingMessage({
        path: ctx.newPath,
        beforeBytes: ctx.beforeBytes,
        afterBytes: ctx.afterBytes,
        problems,
        ...approval,
        jobUrl: ctx.jobUrl,
      });
    } else {
      const base = outcomeText(ctx.outcome);
      outcome = problems.length > 0 ? `${base} · needs attention` : base;
      body = buildMessage({
        workflowName: workflow,
        path: ctx.newPath,
        outcome,
        beforeBytes: ctx.beforeBytes,
        afterBytes: ctx.afterBytes,
        problems,
        reason: null,
        jobUrl: ctx.jobUrl,
      });
    }
    const result = await send(
      ctx.plugin,
      {
        title: renderTitle(settings.title, { workflow, file, outcome }),
        body,
        type: waiting || problems.length > 0 ? 'warning' : 'success',
        tag: settings.tag,
      },
      RUN_TIMEOUT_MS,
    );
    if (result.ok) return { ok: true, message: 'sent through Apprise' };
    return { ok: false, message: result.message, retryable: result.retryable };
  },
});
