import { FetchTimeout, integrationMetadata } from '@transcoda/sdk';
import { fakePluginContext, runTest } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { integration } from './integration.ts';
import { AUTH, BASE, plexFixture, settings } from './test-util.ts';

const identity = plexFixture('identity');
const sections = plexFixture('sections');
const IDENTITY = { match: { url: `${BASE}/identity`, method: 'GET' } };
const SECTIONS = { match: { url: `${BASE}/library/sections/all`, method: 'GET' } };

describe('plex integration test()', () => {
  it('reports the version and the folders of every library', async () => {
    const ctx = fakePluginContext({
      settings,
      responses: [
        { ...IDENTITY, body: identity },
        { ...SECTIONS, body: sections },
      ],
    });
    expect(await runTest(integration, ctx)).toEqual({
      ok: true,
      message: 'Plex Media Server 1.42.2.10156-f737b826c, 3 libraries',
      version: '1.42.2.10156-f737b826c',
      roots: ['/tv', '/movies', '/movies-4k', '/movies/Kids'],
      warnings: [],
    });
    // /identity needs no token; the library list does. Both ask for JSON.
    expect(ctx.calls[0]?.auth).toBeUndefined();
    expect(ctx.calls[1]?.auth).toEqual(AUTH);
    for (const c of ctx.calls) expect(c.headers?.Accept).toBe('application/json');
  });

  it('warns when Plex has no libraries', async () => {
    const ctx = fakePluginContext({
      settings,
      responses: [
        { ...IDENTITY, body: identity },
        { ...SECTIONS, body: { MediaContainer: { size: 0 } } },
      ],
    });
    expect(await runTest(integration, ctx)).toMatchObject({
      ok: true,
      message: 'Plex Media Server 1.42.2.10156-f737b826c, 0 libraries',
      roots: [],
      warnings: ['Plex has no libraries yet'],
    });
  });

  it('is unauthorized when Plex rejects the token', async () => {
    for (const status of [401, 403]) {
      const ctx = fakePluginContext({
        settings,
        responses: [
          { ...IDENTITY, body: identity },
          { ...SECTIONS, status },
        ],
      });
      expect(await runTest(integration, ctx)).toEqual({
        ok: false,
        kind: 'unauthorized',
        message: 'Plex rejected the token',
      });
    }
  });

  it('is other on an error answer', async () => {
    const id = fakePluginContext({ settings, responses: [{ ...IDENTITY, status: 404 }] });
    expect(await runTest(integration, id)).toEqual({
      ok: false,
      kind: 'other',
      message: 'Plex at http://plex:32400 answered 404',
    });
    const list = fakePluginContext({
      settings,
      responses: [
        { ...IDENTITY, body: identity },
        { ...SECTIONS, status: 500 },
      ],
    });
    expect(await runTest(integration, list)).toEqual({
      ok: false,
      kind: 'other',
      message: 'Plex answered 500 to the request for its libraries',
    });
    const odd = fakePluginContext({
      settings,
      responses: [
        { ...IDENTITY, body: identity },
        { ...SECTIONS, body: { MediaContainer: { Directory: 3 } } },
      ],
    });
    expect(await runTest(integration, odd)).toMatchObject({
      kind: 'other',
      message: 'Plex sent an unexpected list of libraries',
    });
  });

  it('is wrong-product when the identity is not a Plex one', async () => {
    for (const body of [{ Version: '10.11.0' }, { MediaContainer: { version: '1.0' } }, null]) {
      const ctx = fakePluginContext({ settings, responses: [{ ...IDENTITY, body }] });
      expect(await runTest(integration, ctx)).toEqual({
        ok: false,
        kind: 'wrong-product',
        message: 'The server at http://plex:32400 does not look like Plex Media Server',
      });
    }
  });

  it('is unreachable on a fetch error', async () => {
    const ctx = fakePluginContext({ settings, responses: [] });
    expect(await runTest(integration, ctx)).toEqual({
      ok: false,
      kind: 'unreachable',
      message: 'Plex is not reachable at http://plex:32400: failed',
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

  it('declares a secret token and the url origin', () => {
    const meta = integrationMetadata(integration);
    expect(meta.allowedOrigins).toEqual(['$settings.url']);
    expect(meta.requires).toBeNull();
    expect(JSON.stringify(meta.settingsSchema)).toContain('token');
  });
});
