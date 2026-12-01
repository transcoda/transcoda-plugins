import type { FinishRunContext, FinishRunResult, NodeMigration, PortSpec } from '@transcoda/sdk';
import { type ArrProduct, arrClient } from './client.ts';
import { coalesce } from './coalesce.ts';
import { runCommand } from './command.ts';
import { describeFailure } from './errors.ts';
import type { JsonValue } from './json.ts';
import { sameFile } from './paths.ts';
import { notKnownMessage } from './roots.ts';

/** Several files of one item finishing within this window share one rescan command. */
const COALESCE_MS = 5000;

/**
 * The Rescan step's outputs (SDK 1.6): the file leaves by Listed when the manager lists the new
 * path after the rescan, and by Not listed when it does not. Listed comes first, so an answer
 * without `output` takes it, as the host does for any `ok: true`.
 */
export const RESCAN_OUTPUTS: PortSpec[] = [
  { id: 'listed', label: 'Listed', type: 'file' },
  { id: 'missing', label: 'Not listed', type: 'file' },
];

/** Version 2 only added the outputs; a version 1 step had none, so no saved edge leaves it. */
export const RESCAN_MIGRATIONS: NodeMigration[] = [
  {
    from: 1,
    to: 2,
    risk: 'safe',
    note: 'adds the Listed and Not listed outputs; the settings are unchanged',
    migrate: (settings) => settings,
  },
];

/** What the Rescan step acts on, as the plugin found it. */
export interface RescanTarget {
  /** True when the manager lists a file at the path the lookup was given. */
  hasFile: boolean;
  /** Coalescing key, one per item: `movie:11`, `series:1`. */
  key: string;
  /** The rescan command, e.g. `{ name: 'RescanMovie', movieId: 11 }`. */
  command: { name: string } & Record<string, JsonValue>;
  /** The item in failure messages: `Example Movie (2019)`, `Example Show`. */
  label: string;
  /** Appended to the success message: ` (Example Movie (2019))`, ` (S01E03)` or nothing. */
  listedSuffix: string;
  /** Appended to the "does not list" message: `; episode S01E03 may show as missing` or nothing. */
  missingSuffix: string;
  /** The item's files as the manager lists them now (read after the rescan, never cached). */
  files: () => Promise<{ path: string }[]>;
}

/**
 * Rescans the item that holds `ctx.originalPath` and checks that the manager then lists
 * `ctx.newPath`. `find` looks an item up by a local path, or gives null when no item covers it.
 * Never throws for an expected failure: those come back as `{ ok: false }`, retryable when a retry
 * could help (a timeout, a command whose status stayed unknown, an unreachable service).
 *
 * The answer names an output whenever the step knows whether the manager lists the file: `listed`,
 * or `missing` (still `ok: false`, so the job shows the problem as before) when the manager does
 * not list the new path after the rescan or knows no item for it. A failure that leaves this open
 * (the rescan failed or timed out, the service is unreachable) names none, so nothing behind the
 * step runs.
 */
export async function rescanAndVerify(
  ctx: FinishRunContext,
  product: ArrProduct,
  timeoutSeconds: number,
  find: (localPath: string) => Promise<RescanTarget | null>,
): Promise<FinishRunResult> {
  const plugin = ctx.plugin;
  try {
    let viaNewPath = false;
    let found = await find(ctx.originalPath);
    if ((found === null || !found.hasFile) && ctx.newPath !== ctx.originalPath) {
      // A container change can leave the manager without the old entry already; the item is
      // still found by folder, and the rescan is what makes the manager list the new file.
      const viaNew = await find(ctx.newPath);
      if (viaNew !== null) {
        found = viaNew;
        viaNewPath = true;
      }
    }
    if (found === null || (!found.hasFile && !viaNewPath)) {
      const unknown = await notKnownMessage(
        plugin,
        product,
        plugin.paths.toRemote(ctx.originalPath),
      );
      return { ok: false, message: `${unknown}; nothing was rescanned`, output: 'missing' };
    }
    const target = found;
    const outcome = await coalesce(target.key, COALESCE_MS, () =>
      runCommand(plugin, arrClient(plugin, product), target.command, {
        timeoutMs: timeoutSeconds * 1000,
      }),
    );
    if (outcome.status === 'failed') {
      return {
        ok: false,
        ...(outcome.retryable ? { retryable: true } : {}),
        message: `${product} rescan of ${target.label} failed: ${outcome.message}`,
      };
    }
    if (outcome.status === 'timeout') {
      return {
        ok: false,
        retryable: true,
        message: `${product} rescan of ${target.label} did not finish within ${timeoutSeconds} s`,
      };
    }
    const newRemote = plugin.paths.toRemote(ctx.newPath);
    if ((await target.files()).some((f) => sameFile(f.path, newRemote))) {
      return {
        ok: true,
        message: `${product} lists ${newRemote}${target.listedSuffix}`,
        output: 'listed',
      };
    }
    return {
      ok: false,
      message: `${product} does not list ${newRemote} after rescan${target.missingSuffix}`,
      output: 'missing',
    };
  } catch (e) {
    const failure = describeFailure(product, e);
    if (failure === null) throw e;
    return { ok: false, retryable: failure.retryable, message: failure.message };
  }
}
