import { parentDir } from '@transcoda/plugin-media-server-common';
import { defineNode, fetchErrorKind, type PluginContext } from '@transcoda/sdk';
import { z } from 'zod';
import { PlexError, plexFetch, type Section, sections, sectionsFor } from './plex.ts';

type Scan = { section: Section; path: string | null };

/**
 * The scans to ask for: the new file's folder in every section that holds it and, after a move or
 * rename, the old file's folder too, so Plex drops the old file. With scope `library`, each of
 * those sections once, in full. An old folder no section holds is left out; a new one is an error.
 */
export function plan(
  all: Section[],
  newFolder: string,
  oldFolder: string | null,
  library: boolean,
): Scan[] | null {
  const forNew = sectionsFor(newFolder, all);
  if (forNew.length === 0) return null;
  const scans: Scan[] = forNew.map((section) => ({ section, path: newFolder }));
  if (oldFolder !== null && oldFolder !== newFolder) {
    for (const section of sectionsFor(oldFolder, all)) scans.push({ section, path: oldFolder });
  }
  if (!library) return scans;
  const keys = new Set<string>();
  const whole: Scan[] = [];
  for (const { section } of scans) {
    if (keys.has(section.key)) continue;
    keys.add(section.key);
    whole.push({ section, path: null });
  }
  return whole;
}

async function scan(plugin: PluginContext, { section, path }: Scan): Promise<void> {
  const q = path === null ? '' : `?${new URLSearchParams({ path })}`;
  const res = await plexFetch(
    plugin,
    `/library/sections/${encodeURIComponent(section.key)}/refresh${q}`,
    { method: 'POST' },
  );
  if (res.status === 401 || res.status === 403) {
    throw new PlexError('Plex rejected the token', true);
  }
  if (res.status !== 200 && res.status !== 204) {
    throw new PlexError(
      `Plex answered ${res.status} to the request to scan ${path ?? `the library ${section.title}`}`,
    );
  }
}

export const refresh = defineNode({
  type: 'plex:refresh',
  version: 1,
  kind: 'finish',
  finishPhase: 'media-server',
  title: 'Refresh in Plex',
  description:
    "After the file is replaced, moved or copied, asks Plex to scan the file's folder (or the whole library that holds it).",
  icon: 'refresh',
  inputs: [{ id: 'file', label: 'File', type: 'file' }],
  outputs: [],
  settings: z.object({
    scope: z
      .enum(['file', 'library'])
      .default('file')
      .describe("Scan only the file's folder, or the whole library that holds it"),
  }),
  async finish(_ctx, settings) {
    return {
      actions: [
        {
          kind: 'plugin',
          description:
            settings.scope === 'library'
              ? 'ask Plex to scan the library that holds the file'
              : "ask Plex to scan the file's folder",
          required: false,
        },
      ],
      reason: 'refresh after the write',
    };
  },
  async run(ctx, settings) {
    const plugin = ctx.plugin;
    const library = settings.scope === 'library';
    const newFolder = parentDir(plugin.paths.toRemote(ctx.newPath));
    const oldFolder =
      ctx.originalPath === ctx.newPath ? null : parentDir(plugin.paths.toRemote(ctx.originalPath));
    try {
      const scans = plan(await sections(plugin), newFolder, oldFolder, library);
      if (scans === null) {
        return {
          ok: false,
          message: `No Plex library holds ${newFolder}; check the path mappings`,
        };
      }
      for (const s of scans) await scan(plugin, s);
      const titles = [...new Set(scans.map((s) => s.section.title))];
      const what = !library
        ? [...new Set(scans.map((s) => s.path))].join(' and ')
        : titles.length === 1
          ? `the library ${titles[0]}`
          : `the libraries ${titles.join(', ')}`;
      return { ok: true, message: `asked Plex to scan ${what}` };
    } catch (e) {
      if (e instanceof PlexError) return { ok: false, message: e.message };
      const kind = fetchErrorKind(e);
      if (kind !== null) {
        return { ok: false, retryable: kind !== 'refused', message: `Plex unreachable: ${kind}` };
      }
      throw e;
    }
  },
});
