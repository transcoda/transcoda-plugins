import type { PluginContext, PluginFetchInput, PluginFetchResponse } from '@transcoda/sdk';

/**
 * What differs between Jellyfin and Emby, which share their API's origin (MediaBrowser): the name
 * in messages, how a request is sent (auth header, base path), where the library folders are
 * listed and how query parameters are spelled.
 */
export interface MediaBrowserApi {
  /** The product name in step results and errors: `Jellyfin`, `Emby`. */
  name: string;
  get(ctx: PluginContext, path: string): Promise<PluginFetchResponse>;
  post(
    ctx: PluginContext,
    path: string,
    body?: PluginFetchInput['body'],
  ): Promise<PluginFetchResponse>;
  /** The library folder list: its path, and the key that holds the list (none: a bare array). */
  libraries: { path: string; key?: string };
  /** Query parameter names as the server's docs spell them: `parentId` or `ParentId`. */
  queryCase: 'camel' | 'pascal';
  /** Further query values for the request that has the server read an item again. */
  rereadExtra?: Record<string, string>;
}

/** URL query from camelCase names, spelled the way `api` documents them. */
export function query(api: MediaBrowserApi, values: Record<string, string>): URLSearchParams {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) {
    q.set(api.queryCase === 'pascal' ? `${k.charAt(0).toUpperCase()}${k.slice(1)}` : k, v);
  }
  return q;
}
