import { definePlugin, type PluginHooks } from '@transcoda/sdk';
import pkg from '../package.json' with { type: 'json' };
import { integration } from './integration.ts';
import { buildMessage } from './message.ts';
import { notify } from './notify.ts';
import { HOOK_TIMEOUT_MS, send } from './send.ts';

export { integration } from './integration.ts';
export { buildMessage, buildWaitingMessage, renderTitle, truncateBytes } from './message.ts';
export { notify } from './notify.ts';

export const hooks: PluginHooks = {
  /** Notifies about any workflow's failed job when `notifyOnFailed` is on; errors are thrown, the host logs them. */
  async onJobFailed(ctx, job) {
    if (job.dryRun || ctx.settings.notifyOnFailed !== true) return;
    const tag = typeof ctx.settings.failedTag === 'string' ? ctx.settings.failedTag : '';
    const result = await send(
      ctx,
      {
        title: 'Transcoda: job failed',
        body: buildMessage({
          workflowName: job.workflowName,
          path: job.path,
          outcome: 'failed',
          beforeBytes: job.beforeBytes,
          afterBytes: job.afterBytes,
          problems: job.problems,
          reason: job.reason,
          jobUrl: job.jobUrl,
        }),
        type: 'failure',
        tag,
      },
      HOOK_TIMEOUT_MS,
    );
    if (!result.ok) throw new Error(result.message);
  },
};

export default definePlugin({
  name: 'apprise',
  version: pkg.version,
  sdk: pkg.transcoda.sdk,
  integration,
  nodes: [notify],
  hooks,
});
