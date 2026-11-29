import { defineNode, fetchErrorKind, type PluginContext } from '@transcoda/sdk';
import { z } from 'zod';
import { findItemByPath, LookupFailed } from './find-item.ts';
import { type MediaBrowserApi, query } from './mediabrowser.ts';

/**
 * The finish step that asks Jellyfin or Emby to rescan a file after Transcoda wrote it: node type
 * `<plugin>:refresh`, the same settings and results for both, with `api.name` in every message.
 */
export function mediaBrowserRefresh(plugin: string, api: MediaBrowserApi) {
  const name = api.name;
  return defineNode({
    type: `${plugin}:refresh`,
    version: 1,
    kind: 'finish',
    finishPhase: 'media-server',
    title: `Refresh in ${name}`,
    description: `After the file is replaced, asks ${name} to rescan it (or the whole library) and to read the new file.`,
    icon: 'refresh',
    inputs: [{ id: 'file', label: 'File', type: 'file' }],
    outputs: [],
    settings: z.object({
      scope: z
        .enum(['file', 'library'])
        .default('file')
        .describe("Rescan only this file's folder, or every library"),
    }),
    async finish(_ctx, settings) {
      return {
        actions: [
          {
            kind: 'plugin',
            description:
              settings.scope === 'library'
                ? `ask ${name} to rescan every library`
                : `ask ${name} to rescan the file`,
            required: false,
          },
        ],
        reason: 'refresh after the write',
      };
    },
    async run(ctx, settings) {
      const plugin = ctx.plugin;
      const library = settings.scope === 'library';
      const remoteNew = plugin.paths.toRemote(ctx.newPath);
      try {
        const res = library
          ? await api.post(plugin, '/Library/Refresh')
          : await api.post(plugin, '/Library/Media/Updated', {
              Updates: [
                { Path: remoteNew, UpdateType: 'Modified' },
                ...(ctx.originalPath !== ctx.newPath
                  ? [{ Path: plugin.paths.toRemote(ctx.originalPath), UpdateType: 'Deleted' }]
                  : []),
              ],
            });
        if (res.status !== 204 && res.status !== 200) {
          return { ok: false, message: `${name} answered ${res.status} to the rescan request` };
        }
        const asked = library
          ? `asked ${name} to rescan every library`
          : `asked ${name} to rescan ${remoteNew}`;
        // A file at a new path is new to the server, which reads it in full. A file replaced in
        // place keeps its modified time, so a rescan leaves the streams stored for the old file.
        if (ctx.originalPath !== ctx.newPath) return { ok: true, message: asked };
        return await reread(api, plugin, remoteNew, asked);
      } catch (e) {
        const kind = fetchErrorKind(e);
        if (kind !== null) {
          return {
            ok: false,
            retryable: kind !== 'refused',
            message: `${name} unreachable: ${kind}`,
          };
        }
        throw e;
      }
    },
  });
}

/** Has the server read the replaced file again, so it stops serving the old file's streams. */
async function reread(
  api: MediaBrowserApi,
  plugin: PluginContext,
  remotePath: string,
  asked: string,
) {
  let id: string | null;
  try {
    id = await findItemByPath(api, plugin, remotePath);
  } catch (e) {
    if (!(e instanceof LookupFailed)) throw e;
    return { ok: false, message: `${asked}, but could not find its item: ${e.message}` };
  }
  if (id === null) return { ok: true, message: `${asked}; ${api.name} has no item for it yet` };
  const q = query(api, {
    metadataRefreshMode: 'FullRefresh',
    imageRefreshMode: 'Default',
    replaceAllMetadata: 'false',
    replaceAllImages: 'false',
    ...api.rereadExtra,
  });
  const res = await api.post(plugin, `/Items/${encodeURIComponent(id)}/Refresh?${q}`);
  if (res.status !== 204 && res.status !== 200) {
    return {
      ok: false,
      message: `${asked}, but ${api.name} answered ${res.status} to the request to read it again`,
    };
  }
  return { ok: true, message: `${asked} and to read the new file` };
}
