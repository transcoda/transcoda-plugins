import { FetchRefused, nodeMetadata } from '@transcoda/sdk';
import {
  fakeHookContext,
  fakePluginContext,
  runFinish,
  runFinishRun,
} from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { refresh } from './refresh.ts';
import { AUTH, BASE, embyFixture, runCtx, settings } from './test-util.ts';

const MAPPINGS = [
  { local: '/data/shows', remote: '/shows' },
  { local: '/data/movies', remote: '/movies' },
];
const UPDATED = { match: { url: `${BASE}/Library/Media/Updated`, method: 'POST' } };
const REFRESH = { match: { url: `${BASE}/Library/Refresh`, method: 'POST' } };
const FOLDERS = {
  match: { url: `${BASE}/Library/VirtualFolders/Query`, method: 'GET' },
  body: embyFixture('virtual-folders'),
};
const NO_LIBRARY = { ...FOLDERS, body: { Items: [], TotalRecordCount: 0 } };
const movie = '/data/movies/Example Movie (2020)/Example Movie.mkv';

describe('emby:refresh', () => {
  it('is an optional media-server finish step', async () => {
    const meta = nodeMetadata(refresh);
    expect(meta.type).toBe('emby:refresh');
    expect(meta.title).toBe('Refresh in Emby');
    expect(meta.kind).toBe('finish');
    expect(meta.finishPhase).toBe('media-server');
    const ctx = { ...fakeHookContext(), model: {} as never };
    expect((await runFinish(refresh, ctx, {})).actions).toEqual([
      { kind: 'plugin', description: 'ask Emby to rescan the file', required: false },
    ]);
    expect((await runFinish(refresh, ctx, { scope: 'library' })).actions).toEqual([
      { kind: 'plugin', description: 'ask Emby to rescan every library', required: false },
    ]);
  });

  it('reports a moved file as modified and the old path as deleted, under /emby', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [{ ...UPDATED, status: 200 }],
    });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, {
        originalPath: '/data/shows/Example Show/S01E01.avi',
        newPath: '/data/shows/Example Show/S01E01.mkv',
      }),
      {},
    );
    expect(res).toEqual({
      ok: true,
      message: 'asked Emby to rescan /shows/Example Show/S01E01.mkv',
    });
    expect(plugin.calls).toHaveLength(1);
    expect(plugin.calls[0]?.auth).toEqual(AUTH);
    expect(plugin.calls[0]?.body).toEqual({
      Updates: [
        { Path: '/shows/Example Show/S01E01.mkv', UpdateType: 'Modified' },
        { Path: '/shows/Example Show/S01E01.avi', UpdateType: 'Deleted' },
      ],
    });
  });

  it('finds a file replaced in place and has Emby read it again, with the documented names', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [
        { ...UPDATED, status: 200 },
        FOLDERS,
        {
          match: {
            url: /\/emby\/Items\?ParentId=12&Fields=Path&EnableImages=false/,
            method: 'GET',
          },
          body: {
            Items: [
              { Id: '40', Path: '/movies/Other Movie (2019)/Other Movie.mkv' },
              { Id: '41', Path: '/movies/Example Movie (2020)/Example Movie.mkv' },
            ],
          },
        },
        { match: { url: /\/emby\/Items\/41\/Refresh\?/, method: 'POST' }, status: 200 },
      ],
    });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, { originalPath: movie, newPath: movie }),
      {},
    );
    expect(res).toEqual({
      ok: true,
      message:
        'asked Emby to rescan /movies/Example Movie (2020)/Example Movie.mkv and to read the new file',
    });
    const q = new URL(plugin.calls.at(-1)?.url ?? '').searchParams;
    expect(Object.fromEntries(q)).toEqual({
      MetadataRefreshMode: 'FullRefresh',
      ImageRefreshMode: 'Default',
      ReplaceAllMetadata: 'false',
      ReplaceAllImages: 'false',
    });
    for (const c of plugin.calls) expect(c.auth).toEqual(AUTH);
  });

  it('is ok when Emby has no item for the file yet', async () => {
    const plugin = fakePluginContext({
      settings,
      mappings: MAPPINGS,
      responses: [{ ...UPDATED, status: 204 }, NO_LIBRARY],
    });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, { originalPath: movie, newPath: movie }),
      {},
    );
    expect(res).toEqual({
      ok: true,
      message:
        'asked Emby to rescan /movies/Example Movie (2020)/Example Movie.mkv; Emby has no item for it yet',
    });
  });

  it('scans every library with scope library', async () => {
    const plugin = fakePluginContext({
      settings,
      responses: [{ ...REFRESH, status: 200 }],
    });
    const res = await runFinishRun(
      refresh,
      runCtx(plugin, { originalPath: '/data/a.avi', newPath: '/data/a.mkv' }),
      { scope: 'library' },
    );
    expect(res).toEqual({ ok: true, message: 'asked Emby to rescan every library' });
  });

  it('is not ok on an error answer, and says why the lookup failed', async () => {
    const failed = fakePluginContext({ settings, responses: [{ ...UPDATED, status: 500 }] });
    expect(
      await runFinishRun(refresh, runCtx(failed, { originalPath: movie, newPath: movie }), {}),
    ).toEqual({ ok: false, message: 'Emby answered 500 to the rescan request' });
    const lookup = fakePluginContext({
      settings,
      responses: [
        { ...UPDATED, status: 204 },
        { ...FOLDERS, body: [] },
      ],
    });
    expect(
      await runFinishRun(refresh, runCtx(lookup, { originalPath: movie, newPath: movie }), {}),
    ).toEqual({
      ok: false,
      message: `asked Emby to rescan ${movie}, but could not find its item: Emby sent an unexpected answer`,
    });
  });

  it('is retryable when unreachable, but not when the connection is refused', async () => {
    const plugin = fakePluginContext({ settings, responses: [] });
    expect(
      await runFinishRun(refresh, runCtx(plugin, { originalPath: movie, newPath: movie }), {}),
    ).toEqual({ ok: false, retryable: true, message: 'Emby unreachable: failed' });
    plugin.fetch = async () => {
      throw new FetchRefused('refused');
    };
    expect(
      await runFinishRun(refresh, runCtx(plugin, { originalPath: movie, newPath: movie }), {}),
    ).toEqual({ ok: false, retryable: false, message: 'Emby unreachable: refused' });
  });
});
