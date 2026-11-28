import { defineNode } from '@transcoda/sdk';
import { z } from 'zod';
import { buildEmbed, buildWaitingEmbed, type Embed } from './embed.ts';
import { integration } from './integration.ts';
import { postMessage } from './post.ts';

// Older cores give FinishRunContext no workflowName; the embed is then titled with the product name.
const FALLBACK_TITLE = 'Transcoda';

const settingsSchema = z.object({
  events: z
    .enum(['done', 'problems-only'])
    .default('done')
    .describe(
      'Post on every finished job, or only when the job needs attention (a result waiting for approval always does)',
    ),
  mentionRoleId: z
    .string()
    .regex(/^\d{5,25}$/)
    .optional()
    .describe('Role id to mention when a job needs attention or a result waits for approval'),
});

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

function workflowTitle(ctx: object): string {
  const name = (ctx as { workflowName?: unknown }).workflowName;
  return typeof name === 'string' && name.trim() !== '' ? name : FALLBACK_TITLE;
}

export const notify = defineNode({
  type: 'discord:notify',
  version: 1,
  kind: 'finish',
  finishPhase: 'notify',
  title: 'Notify (Discord)',
  description:
    'Posts an embed to a Discord channel through a webhook when a job is done or a result waits for approval.',
  icon: 'bell',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [],
  settings: settingsSchema,
  async finish() {
    return {
      actions: [{ kind: 'plugin', description: 'post to Discord', required: false }],
      reason: 'notify after the write',
    };
  },
  async run(ctx, settings) {
    const problems = ctx.problemsSoFar.filter((p) => p.trim() !== '');
    // A result waiting for approval needs a person, so it counts as needing attention: it is
    // sent under problems-only too, and mentions the role.
    const waiting = ctx.outcome === 'waiting';
    const attention = waiting || problems.length > 0;
    if (settings.events === 'problems-only' && !attention) {
      return { ok: true, message: 'nothing to report' };
    }
    const account = integration.settings.safeParse(ctx.plugin.settings);
    const username = account.success ? account.data.username : 'Transcoda';
    let embed: Embed;
    if (waiting) {
      embed = buildWaitingEmbed({
        workflowName: workflowTitle(ctx),
        path: ctx.newPath,
        beforeBytes: ctx.beforeBytes,
        afterBytes: ctx.afterBytes,
        problems,
        ...approvalOf(ctx),
        jobUrl: ctx.jobUrl,
      });
    } else {
      embed = buildEmbed({
        workflowName: workflowTitle(ctx),
        path: ctx.newPath,
        outcome: outcomeText(ctx.outcome),
        beforeBytes: ctx.beforeBytes,
        afterBytes: ctx.afterBytes,
        problems,
        reason: null,
        jobUrl: ctx.jobUrl,
      });
    }
    const result = await postMessage(ctx.plugin, {
      username,
      embed,
      mentionRoleId: attention ? settings.mentionRoleId : undefined,
    });
    if (result.ok) return { ok: true, message: 'posted to Discord' };
    return result.retryable === undefined
      ? { ok: false, message: result.message }
      : { ok: false, retryable: result.retryable, message: result.message };
  },
});
