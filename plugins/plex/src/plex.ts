import { isWithin, stripTrailingSlashes } from '@transcoda/plugin-media-server-common';
import type { PluginContext, PluginFetchResponse } from '@transcoda/sdk';

/** A Plex library section: its key, its title and the folders it holds, as Plex sees them. */
export type Section = { key: string; title: string; locations: string[] };

/** A request Plex answered, but not as asked; `unauthorized` when it rejected the token. */
export class PlexError extends Error {
  constructor(
    message: string,
    readonly unauthorized = false,
  ) {
    super(message);
  }
}

export function plexBase(ctx: PluginContext): string {
  return stripTrailingSlashes(String(ctx.settings.url));
}

/**
 * One request to Plex Media Server. Plex answers XML unless asked for JSON. The token travels only
 * inside the structured `auth` field, in the `X-Plex-Token` header Plex documents: the host
 * tokenises it, so the real value never exists in this process's request.
 */
export function plexFetch(
  ctx: PluginContext,
  path: string,
  opts: { method?: 'GET' | 'POST'; authed?: boolean } = {},
): Promise<PluginFetchResponse> {
  const method = opts.method ?? 'GET';
  return ctx.fetch({
    url: `${plexBase(ctx)}${path}`,
    method,
    headers: {
      Accept: 'application/json',
      'X-Plex-Client-Identifier': 'transcoda-plugin-plex',
      'X-Plex-Product': 'Transcoda',
    },
    ...(opts.authed === false
      ? {}
      : { auth: { header: { name: 'X-Plex-Token', value: String(ctx.settings.token) } } }),
    accept: method === 'GET' ? 'json' : 'none',
  });
}

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function text(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v !== '' ? v : null;
}

/** The `MediaContainer` of a Plex JSON answer, or null when the body has none. */
export function container(body: unknown): Record<string, unknown> | null {
  return rec(rec(body)?.MediaContainer);
}

/** Every library section Plex lists (`GET /library/sections/all`). */
export async function sections(ctx: PluginContext): Promise<Section[]> {
  const res = await plexFetch(ctx, '/library/sections/all');
  if (res.status === 401 || res.status === 403) {
    throw new PlexError('Plex rejected the token', true);
  }
  if (res.status !== 200) {
    throw new PlexError(`Plex answered ${res.status} to the request for its libraries`);
  }
  const dirs = container(res.body)?.Directory;
  // A server without libraries leaves Directory out.
  if (dirs === undefined && container(res.body) !== null) return [];
  if (!Array.isArray(dirs)) throw new PlexError('Plex sent an unexpected list of libraries');
  const out: Section[] = [];
  for (const d of dirs) {
    const r = rec(d);
    const key = text(r?.key);
    if (r === null || key === null) continue;
    const locations = (Array.isArray(r.Location) ? r.Location : [])
      .map((l) => text(rec(l)?.path))
      .filter((p): p is string => p !== null);
    out.push({ key, title: text(r.title) ?? key, locations });
  }
  return out;
}

/** The sections that hold `folder`: one of their locations is the folder or contains it. */
export function sectionsFor(folder: string, all: Section[]): Section[] {
  return all.filter((s) => s.locations.some((l) => isWithin(folder, l)));
}
