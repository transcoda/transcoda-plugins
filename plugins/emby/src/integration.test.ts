import { FetchTimeout, integrationMetadata } from '@transcoda/sdk';
import { fakePluginContext, runDiscoveryMatch, runTest } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { embyBase } from './auth.ts';
import { integration } from './integration.ts';
import { AUTH, BASE, embyFixture, settings } from './test-util.ts';

const info = embyFixture('system-info');
const folders = embyFixture('virtual-folders');
const INFO = { match: { url: `${BASE}/System/Info`, method: 'GET' } };
const FOLDERS = { match: { url: `${BASE}/Library/VirtualFolders/Query`, method: 'GET' } };

describe('emby integration test()', () => {
  it('reports the version, the server name and the library folders', async () => {
    const ctx = fakePluginContext({
      settings,
      responses: [
        { ...INFO, body: info },
        { ...FOLDERS, body: folders },
      ],
    });
    expect(await runTest(integration, ctx)).toEqual({
      ok: true,
      message: 'Emby 4.9.1.80 (Example Emby)',
      version: '4.9.1.80',
      roots: ['/shows', '/movies', '/movies-4k'],
      warnings: [],
    });
    for (const c of ctx.calls) expect(c.auth).toEqual(AUTH);
  });

  it('still passes, with a warning, when the library folders cannot be listed', async () => {
    const ctx = fakePluginContext({
      settings,
      responses: [
        { ...INFO, body: info },
        { ...FOLDERS, status: 404 },
      ],
    });
    expect(await runTest(integration, ctx)).toEqual({
      ok: true,
      message: 'Emby 4.9.1.80 (Example Emby)',
      version: '4.9.1.80',
      warnings: [
        "Could not list Emby's libraries: Emby answered 404 to /Library/VirtualFolders/Query",
      ],
    });
  });

  it('is unauthorized on 401 and 403', async () => {
    for (const status of [401, 403]) {
      const ctx = fakePluginContext({ settings, responses: [{ ...INFO, status }] });
      expect(await runTest(integration, ctx)).toEqual({
        ok: false,
        kind: 'unauthorized',
        message: 'Emby rejected the API key',
      });
    }
  });

  it('is other on any other status', async () => {
    const ctx = fakePluginContext({ settings, responses: [{ ...INFO, status: 404 }] });
    expect(await runTest(integration, ctx)).toEqual({
      ok: false,
      kind: 'other',
      message: 'Emby at http://emby:8096 answered 404',
    });
  });

  it('is wrong-product without a version, and for a Jellyfin server', async () => {
    const none = fakePluginContext({ settings, responses: [{ ...INFO, body: { hello: 1 } }] });
    expect(await runTest(integration, none)).toMatchObject({
      ok: false,
      kind: 'wrong-product',
      message: 'The server at http://emby:8096 does not look like Emby',
    });
    const jellyfin = fakePluginContext({
      settings,
      responses: [{ ...INFO, body: { Version: '10.11.0', ProductName: 'Jellyfin Server' } }],
    });
    expect(await runTest(integration, jellyfin)).toMatchObject({
      ok: false,
      kind: 'wrong-product',
      message: 'The server at http://emby:8096 is Jellyfin; use the Jellyfin plugin',
    });
  });

  it('is unreachable on a fetch error', async () => {
    const ctx = fakePluginContext({ settings, responses: [] });
    expect(await runTest(integration, ctx)).toEqual({
      ok: false,
      kind: 'unreachable',
      message: 'Emby is not reachable at http://emby:8096: failed',
    });
    const timeout = fakePluginContext({ settings });
    timeout.fetch = async () => {
      throw new FetchTimeout('slow');
    };
    expect(await runTest(integration, timeout)).toMatchObject({
      kind: 'unreachable',
      message: expect.stringContaining('timeout'),
    });
  });

  it('declares a secret API key, the url origin and no version requirement', () => {
    const meta = integrationMetadata(integration);
    expect(meta.allowedOrigins).toEqual(['$settings.url']);
    expect(meta.requires).toBeNull();
    expect(JSON.stringify(meta.settingsSchema)).toContain('apiKey');
  });
});

describe('embyBase', () => {
  const base = (url: string) => embyBase(fakePluginContext({ settings: { ...settings, url } }));

  it('adds /emby, once, and drops trailing slashes', () => {
    expect(base('http://emby:8096')).toBe('http://emby:8096/emby');
    expect(base('http://emby:8096/')).toBe('http://emby:8096/emby');
    expect(base('http://emby:8096/emby')).toBe('http://emby:8096/emby');
    expect(base('http://emby:8096/emby/')).toBe('http://emby:8096/emby');
    expect(base('https://example.invalid/media')).toBe('https://example.invalid/media/emby');
  });
});

describe('discovery', () => {
  const spec = () => integration.discovery ?? { setting: '', ports: [], probes: [] };
  const pub = embyFixture('system-info-public');

  it('core finds Emby by its public system info, with version and name', () => {
    expect(spec()).toMatchObject({ setting: 'url', hostnames: ['emby'], ports: [8096] });
    expect(runDiscoveryMatch(spec(), { '/System/Info/Public': { body: pub } })).toEqual({
      match: true,
      version: '4.9.1.80',
      name: 'Example Emby',
    });
  });

  it('Emby sends no ProductName; matching does not need one', () => {
    expect(pub).not.toHaveProperty('ProductName');
  });

  it('Jellyfin, which answers the same path, is not Emby', () => {
    // Jellyfin's public system info, as in test/fixtures/jellyfin/system-info-public.json.
    const jellyfin = {
      LocalAddress: 'http://192.0.2.10:8096',
      ServerName: 'Example Jellyfin',
      Version: '12.2.0',
      ProductName: 'Jellyfin Server',
      OperatingSystem: '',
      Id: '0123456789abcdef0123456789abcdef',
      StartupWizardCompleted: true,
    };
    expect(runDiscoveryMatch(spec(), { '/System/Info/Public': { body: jellyfin } }).match).toBe(
      false,
    );
  });

  it('a server that answers without a version or id is not Emby', () => {
    const { Version: _v, ...noVersion } = pub as Record<string, unknown>;
    expect(
      runDiscoveryMatch(spec(), {
        '/System/Info/Public': { body: noVersion as typeof pub },
      }).match,
    ).toBe(false);
  });
});
