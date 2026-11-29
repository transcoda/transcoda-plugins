import {
  allowInsecureTls,
  defineIntegration,
  fetchErrorKind,
  type IntegrationTestFail,
  type IntegrationTestOk,
  type PluginContext,
  pathMappings,
  secret,
  url,
} from '@transcoda/sdk';
import { z } from 'zod';
import { container, PlexError, plexFetch, sections } from './plex.ts';

function originOf(ctx: PluginContext): string {
  const raw = String(ctx.settings.url);
  try {
    return new URL(raw).origin;
  } catch {
    return raw; // the settings schema already validated it as a url
  }
}

async function test(ctx: PluginContext): Promise<IntegrationTestOk | IntegrationTestFail> {
  const origin = originOf(ctx);
  try {
    // `/identity` needs no token, so a wrong address shows apart from a wrong token.
    const identity = await plexFetch(ctx, '/identity', { authed: false });
    if (identity.status !== 200) {
      return { ok: false, kind: 'other', message: `Plex at ${origin} answered ${identity.status}` };
    }
    const mc = container(identity.body);
    const version = mc !== null && typeof mc.version === 'string' ? mc.version : '';
    if (version === '' || typeof mc?.machineIdentifier !== 'string') {
      return {
        ok: false,
        kind: 'wrong-product',
        message: `The server at ${origin} does not look like Plex Media Server`,
      };
    }
    let list: Awaited<ReturnType<typeof sections>>;
    try {
      list = await sections(ctx);
    } catch (e) {
      if (!(e instanceof PlexError)) throw e;
      return { ok: false, kind: e.unauthorized ? 'unauthorized' : 'other', message: e.message };
    }
    const n = list.length;
    return {
      ok: true,
      message: `Plex Media Server ${version}, ${n} ${n === 1 ? 'library' : 'libraries'}`,
      version,
      roots: [...new Set(list.flatMap((s) => s.locations))],
      warnings: n === 0 ? ['Plex has no libraries yet'] : [],
    };
  } catch (e) {
    const kind = fetchErrorKind(e);
    if (kind !== null) {
      return {
        ok: false,
        kind: 'unreachable',
        message: `Plex is not reachable at ${origin}: ${kind}`,
      };
    }
    throw e;
  }
}

export const integration = defineIntegration({
  id: 'plex',
  title: 'Plex',
  settings: z.object({
    url: url().describe('Plex Media Server URL, for example http://plex:32400'),
    token: secret().describe(
      'Plex token (X-Plex-Token) of the server\'s owner; Plex\'s help article "Finding an authentication token" shows where to find it',
    ),
    pathMappings: pathMappings().describe(
      'Paths as Plex sees them → paths as Transcoda sees them, for example /tv → /data/shows; leave empty when both see the same folders',
    ),
    allowInsecureTls: allowInsecureTls(),
  }),
  allowedOrigins: ['$settings.url'],
  test,
});
