import { type MediaBrowserApi, stripTrailingSlashes } from '@transcoda/plugin-media-server-common';
import type { PluginContext, PluginFetchInput, PluginFetchResponse } from '@transcoda/sdk';

/**
 * Emby serves its API under `/emby` (`http[s]://hostname:port/emby/{apipath}` in its docs). A URL
 * that already ends in `/emby` is used as it is.
 */
export function embyBase(ctx: PluginContext): string {
  const url = stripTrailingSlashes(String(ctx.settings.url));
  return url.toLowerCase().endsWith('/emby') ? url : `${url}/emby`;
}

/**
 * The API key travels only inside the structured `auth` field, in the `X-Emby-Token` header Emby
 * documents: the host tokenises it, so the real value never exists in this process's request.
 */
export function embyAuth(ctx: PluginContext): PluginFetchInput['auth'] {
  return { header: { name: 'X-Emby-Token', value: String(ctx.settings.apiKey) } };
}

function request(
  ctx: PluginContext,
  method: 'GET' | 'POST',
  path: string,
  body?: PluginFetchInput['body'],
): Promise<PluginFetchResponse> {
  return ctx.fetch({
    url: `${embyBase(ctx)}${path}`,
    method,
    auth: embyAuth(ctx),
    ...(body === undefined ? {} : { body }),
    accept: method === 'GET' ? 'json' : 'none',
  });
}

export const embyGet = (ctx: PluginContext, path: string) => request(ctx, 'GET', path);
export const embyPost = (ctx: PluginContext, path: string, body?: PluginFetchInput['body']) =>
  request(ctx, 'POST', path, body);

export const embyApi: MediaBrowserApi = {
  name: 'Emby',
  get: embyGet,
  post: embyPost,
  libraries: { path: '/Library/VirtualFolders/Query', key: 'Items' },
  queryCase: 'pascal',
};
