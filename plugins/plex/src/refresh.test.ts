import { isWithin } from '@transcoda/plugin-media-server-common';
import { FetchRefused, nodeMetadata } from '@transcoda/sdk';
import {
  fakeHookContext,
  fakePluginContext,
  runFinish,
  runFinishRun,
} from '@transcoda/sdk/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Section } from './plex.ts';
import { plan, refresh } from './refresh.ts';
import { AUTH, BASE, plexFixture, runCtx, settings } from './test-util.ts';

const MAPPINGS = [
  { local: '/data/shows', remote: '/tv' },
  { local: '/data/movies', remote: '/movies' },
];
const SECTIONS = {
  match: { url: `${BASE}/library/sections/all`, method: 'GET' },
  body: plexFixture('sections'),
};
const scan = (key: string, status = 200) => ({
  match: { url: new RegExp(`^${BASE}/library/sections/${key}/refresh(\\?|$)`), method: 'POST' },
  status,
});
const episode = '/data/shows/Example Show/Season 01/Example Show - S01E01.mkv';

function scanned(plugin: ReturnType<typeof fakePluginContext>) {
  return plugin.calls
    .filter((c) => c.method === 'POST')
    .map((c) => {
      const u = new URL(c.url);
      return `${u.pathname} ${u.searchParams.get('path') ?? '(whole library)'}`;
    });
}

describe('plex:refresh', () => {
  it('is an optional media-server finish step', async () => {
    const meta = nodeMetadata(refresh);
    expect(meta.type).toBe('plex:refresh');
    expect(meta.kind).toBe('finish');
    expect(meta.finishPhase).toBe('media-server');
    const ctx = { ...fakeHookContext(), model: {} as never };
    expect((await runFinish(refresh, ctx, {})).actions).toEqual([
      { kind: 'plugin', description: "ask Plex to scan the file's folder", required: false },
    ]);
    expect((await runFinish(refresh, ctx, { scope: 'library' })).actions).toEqual([
      {
        kind: 'plugin',
        description: 'ask Plex to scan the library that holds the file',
        required: false,
      },
    ]);
  });

  it('scans the folder of a file replaced in place, in the library that holds it', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [SECTIONS, scan('1')],
    });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, { originalPath: episode, newPath: episode }),
      {},
    );
    expect(res).toEqual({ ok: true, message: 'asked Plex to scan /tv/Example Show/Season 01' });
    expect(scanned(plugin)).toEqual(['/library/sections/1/refresh /tv/Example Show/Season 01']);
    for (const c of plugin.calls) {
      expect(c.auth).toEqual(AUTH);
      expect(c.headers?.Accept).toBe('application/json');
    }
  });

  it('after a move, scans the old folder too, so Plex drops the old file', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [SECTIONS, scan('2'), scan('2')],
    });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, {
        originalPath: '/data/movies/Example Movie (2020)/Example Movie.avi',
        newPath: '/data/movies/Example Movie (2020) 2160p/Example Movie.mkv',
      }),
      {},
    );
    expect(res).toEqual({
      ok: true,
      message:
        'asked Plex to scan /movies/Example Movie (2020) 2160p and /movies/Example Movie (2020)',
    });
    expect(scanned(plugin)).toEqual([
      '/library/sections/2/refresh /movies/Example Movie (2020) 2160p',
      '/library/sections/2/refresh /movies/Example Movie (2020)',
    ]);
  });

  it('a rename in the same folder scans it once', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [SECTIONS, scan('1')],
    });
    await runFinishRun(
      refresh,
      runCtx(plugin, { originalPath: episode.replace('.mkv', '.avi'), newPath: episode }),
      {},
    );
    expect(scanned(plugin)).toHaveLength(1);
  });

  it('scans every library that holds the folder', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [SECTIONS, scan('2'), scan('3')],
    });
    const p = '/data/movies/Kids/Example Movie (2021)/Example Movie.mkv';
    const res = await runFinishRun(refresh, runCtx(plugin, { originalPath: p, newPath: p }), {});
    expect(res.ok).toBe(true);
    expect(scanned(plugin)).toEqual([
      '/library/sections/2/refresh /movies/Kids/Example Movie (2021)',
      '/library/sections/3/refresh /movies/Kids/Example Movie (2021)',
    ]);
  });

  it('scans the whole library with scope library', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [SECTIONS, scan('1')],
    });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, { originalPath: episode, newPath: episode }),
      { scope: 'library' },
    );
    expect(res).toEqual({ ok: true, message: 'asked Plex to scan the library TV Shows' });
    expect(scanned(plugin)).toEqual(['/library/sections/1/refresh (whole library)']);
  });

  it('is not ok when no library holds the file, and names the folder', async () => {
    const plugin = fakePluginContext({ settings, responses: [SECTIONS] });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, { originalPath: episode, newPath: episode }),
      {},
    );
    expect(res).toEqual({
      ok: false,
      message: 'No Plex library holds /data/shows/Example Show/Season 01; check the path mappings',
    });
    expect(scanned(plugin)).toEqual([]);
  });

  it('is not ok when Plex rejects the token or the scan', async () => {
    const denied = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [{ ...SECTIONS, status: 401 }],
    });
    expect(
      await runFinishRun(refresh, runCtx(denied, { originalPath: episode, newPath: episode }), {}),
    ).toEqual({ ok: false, message: 'Plex rejected the token' });
    const failed = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [SECTIONS, scan('1', 500)],
    });
    expect(
      await runFinishRun(refresh, runCtx(failed, { originalPath: episode, newPath: episode }), {}),
    ).toEqual({
      ok: false,
      message: 'Plex answered 500 to the request to scan /tv/Example Show/Season 01',
    });
  });

  it('is retryable when unreachable, but not when the connection is refused', async () => {
    const plugin = fakePluginContext({ settings, responses: [] });
    expect(
      await runFinishRun(refresh, runCtx(plugin, { originalPath: episode, newPath: episode }), {}),
    ).toEqual({ ok: false, retryable: true, message: 'Plex unreachable: failed' });
    plugin.fetch = async () => {
      throw new FetchRefused('refused');
    };
    expect(
      await runFinishRun(refresh, runCtx(plugin, { originalPath: episode, newPath: episode }), {}),
    ).toEqual({ ok: false, retryable: false, message: 'Plex unreachable: refused' });
  });

  it('encodes the folder in the query, whatever characters it holds', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [SECTIONS, scan('2')],
    });
    const p = '/data/movies/Example & Movie #1 (2020) 100%/a.mkv';
    await runFinishRun(refresh, runCtx(plugin, { originalPath: p, newPath: p }), {});
    expect(scanned(plugin)).toEqual([
      '/library/sections/2/refresh /movies/Example & Movie #1 (2020) 100%',
    ]);
  });
});

describe('plan (properties)', () => {
  const name = fc.string({ unit: fc.constantFrom('a', 'B', ' ', '-', '.', 'é'), minLength: 1 });
  const folder = fc
    .array(
      name.filter((s) => s !== '.' && s !== '..'),
      { minLength: 1, maxLength: 4 },
    )
    .map((p) => `/${p.join('/')}`);
  const section = fc.record({
    key: fc.integer({ min: 1, max: 50 }).map(String),
    title: name,
    locations: fc.array(folder, { maxLength: 3 }),
  });
  const sections = fc.array(section, { maxLength: 5 });

  it('every scan lies inside one of its library folders, and only the new one may be missing', () => {
    fc.assert(
      fc.property(
        sections,
        folder,
        fc.option(folder),
        fc.boolean(),
        (all, now, before, library) => {
          const scans = plan(all as Section[], now, before, library);
          const holding = all.filter((s) => s.locations.some((l) => isWithin(now, l)));
          if (holding.length === 0) {
            expect(scans).toBeNull();
            return;
          }
          expect(scans).not.toBeNull();
          for (const s of scans ?? []) {
            if (library) expect(s.path).toBeNull();
            else {
              expect([now, before]).toContain(s.path);
              expect(s.section.locations.some((l) => isWithin(s.path ?? '', l))).toBe(true);
            }
          }
          if (library) {
            const keys = (scans ?? []).map((s) => s.section.key);
            expect(new Set(keys).size).toBe(keys.length);
          }
        },
      ),
    );
  });

  it('never picks a library whose folder only shares a string prefix', () => {
    fc.assert(
      fc.property(folder, name, (root, extra) => {
        const sibling: Section = { key: '9', title: 'x', locations: [root] };
        expect(plan([sibling], `${root}${extra}/x`, null, false)).toBeNull();
      }),
    );
  });
});
