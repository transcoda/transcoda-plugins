import { LookupFailed, libraryFolders } from '@transcoda/plugin-media-server-common';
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
import { embyApi, embyGet } from './auth.ts';

function field(body: unknown, key: string): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const v = (body as Record<string, unknown>)[key];
  return typeof v === 'string' && v !== '' ? v : null;
}

function originOf(ctx: PluginContext): string {
  const raw = String(ctx.settings.url);
  try {
    return new URL(raw).origin;
  } catch {
    return raw; // the settings schema already validated it as a url
  }
}

/** The folders Emby's libraries hold, so Transcoda can warn about a missing path mapping. */
async function roots(ctx: PluginContext): Promise<{ roots?: string[]; warnings: string[] }> {
  try {
    const folders = await libraryFolders(embyApi, ctx);
    return { roots: [...new Set(folders.flatMap((f) => f.locations))], warnings: [] };
  } catch (e) {
    if (!(e instanceof LookupFailed)) throw e;
    return { warnings: [`Could not list Emby's libraries: ${e.message}`] };
  }
}

async function test(ctx: PluginContext): Promise<IntegrationTestOk | IntegrationTestFail> {
  const origin = originOf(ctx);
  try {
    const info = await embyGet(ctx, '/System/Info');
    if (info.status === 401 || info.status === 403) {
      return { ok: false, kind: 'unauthorized', message: 'Emby rejected the API key' };
    }
    if (info.status !== 200) {
      return { ok: false, kind: 'other', message: `Emby at ${origin} answered ${info.status}` };
    }
    const version = field(info.body, 'Version');
    if (version === null) {
      return {
        ok: false,
        kind: 'wrong-product',
        message: `The server at ${origin} does not look like Emby`,
      };
    }
    // Jellyfin answers the same request and names itself; Emby documents no ProductName.
    if (field(info.body, 'ProductName')?.toLowerCase().includes('jellyfin')) {
      return {
        ok: false,
        kind: 'wrong-product',
        message: `The server at ${origin} is Jellyfin; use the Jellyfin plugin`,
      };
    }
    const name = field(info.body, 'ServerName');
    return {
      ok: true,
      message: name === null ? `Emby ${version}` : `Emby ${version} (${name})`,
      version,
      ...(await roots(ctx)),
    };
  } catch (e) {
    const kind = fetchErrorKind(e);
    if (kind !== null) {
      return {
        ok: false,
        kind: 'unreachable',
        message: `Emby is not reachable at ${origin}: ${kind}`,
      };
    }
    throw e;
  }
}

export const integration = defineIntegration({
  id: 'emby',
  title: 'Emby',
  settings: z.object({
    url: url().describe('Emby URL, for example http://emby:8096'),
    apiKey: secret().describe('API key (Emby dashboard → Advanced → API Keys)'),
    pathMappings: pathMappings().describe(
      'Paths as Emby sees them → paths as Transcoda sees them, for example /shows → /data/shows; leave empty when both see the same folders',
    ),
    allowInsecureTls: allowInsecureTls(),
  }),
  allowedOrigins: ['$settings.url'],
  // The anonymous public system info, which Emby also answers at the root. Emby's has no
  // ProductName; its LocalAddresses list is what tells it from Jellyfin's answer on the same path
  // (Jellyfin has ProductName "Jellyfin Server" and no LocalAddresses). The version and server
  // name are the ones it reports.
  discovery: {
    setting: 'url',
    hostnames: ['emby'],
    ports: [8096],
    probes: [
      {
        path: '/System/Info/Public',
        json: [
          { field: 'Version', present: true },
          { field: 'Id', present: true },
        ],
        bodyIncludes: '"LocalAddresses"',
      },
    ],
    version: { probe: 0, field: 'Version' },
    name: { probe: 0, field: 'ServerName' },
  },
  test,
});
