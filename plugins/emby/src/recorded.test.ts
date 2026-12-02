// The plugin against real Emby answers, once per line in fixtures/versions.json. `pnpm record
// emby` runs these same cases against a seeded Emby container and saves what it answered
// (docs/recording.md); a normal run replays those answers and fails on any request they lack.
import { serviceLines } from '@transcoda/plugin-test-utils/replay';
import { runFinishRun, runTest } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { integration } from './integration.ts';
import { refresh } from './refresh.ts';
import { runCtx } from './test-util.ts';

// The seeded library (scripts/record/services/emby.mjs): Emby sees it under /media, Transcoda
// under /data.
const MAPPINGS = [
  { remote: '/media/shows', local: '/data/shows' },
  { remote: '/media/movies', local: '/data/movies' },
];
const EPISODE = 'The Larchwood Files/Season 01/The Larchwood Files - S01E01.mkv';
const MOVIE = 'The Glass Orchard (2021)/The Glass Orchard (2021).mkv';

const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'emby');

describe.each(lines)('$label', (line) => {
  it('the connection test passes and lists the library folders', async () => {
    const c = line.case('integration-test');
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toMatchObject({
      ok: true,
      message: `Emby ${line.version} (emby)`,
      version: line.version,
    });
    expect(r.ok && [...(r.roots ?? [])].sort()).toEqual(['/media/movies', '/media/shows']);
    expect(r.ok && r.warnings).toEqual([]);
  });

  it('the connection test reports a wrong API key', async () => {
    const c = line.case('unauthorized', { settings: { apiKey: 'not-the-api-key' } });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({ ok: false, kind: 'unauthorized', message: 'Emby rejected the API key' });
  });

  it('on a host before Transcoda 0.13.0, a wrong API key reads as unreachable', async () => {
    // Emby answers a wrong key with 401 and a text/plain body. Hosts before 0.13.0 fail a JSON
    // request whose answer is not JSON before the plugin sees the status (transcoda/transcoda#504).
    const c = line.case('unauthorized', {
      settings: { apiKey: 'not-the-api-key' },
      core: '0.12.0',
    });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: false,
      kind: 'unreachable',
      message: `Emby is not reachable at ${new URL(line.settings.url).origin}: failed`,
    });
  });

  it('reports a moved file as modified and its old path as deleted', async () => {
    const c = line.case('refresh-moved', { mappings: MAPPINGS });
    const newPath = `/data/shows/${EPISODE}`;
    const r = await runFinishRun(
      refresh,
      runCtx(c.ctx, { originalPath: newPath.replace(/\.mkv$/, '.avi'), newPath }),
      {},
    );
    c.done();
    expect(r).toEqual({ ok: true, message: `asked Emby to rescan /media/shows/${EPISODE}` });
  });

  it('finds an episode replaced in place and has Emby read it again', async () => {
    const c = line.case('refresh-episode-in-place', { mappings: MAPPINGS });
    const path = `/data/shows/${EPISODE}`;
    const r = await runFinishRun(refresh, runCtx(c.ctx, { originalPath: path, newPath: path }), {});
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `asked Emby to rescan /media/shows/${EPISODE} and to read the new file`,
    });
  });

  it('finds a movie replaced in place and has Emby read it again', async () => {
    const c = line.case('refresh-movie-in-place', { mappings: MAPPINGS });
    const path = `/data/movies/${MOVIE}`;
    const r = await runFinishRun(refresh, runCtx(c.ctx, { originalPath: path, newPath: path }), {});
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `asked Emby to rescan /media/movies/${MOVIE} and to read the new file`,
    });
  });

  it('says so when Emby has no item for a file yet', async () => {
    const c = line.case('refresh-unknown-file', { mappings: MAPPINGS });
    const path = '/data/shows/The Larchwood Files/Season 01/The Larchwood Files - S01E09.mkv';
    const r = await runFinishRun(refresh, runCtx(c.ctx, { originalPath: path, newPath: path }), {});
    c.done();
    expect(r).toEqual({
      ok: true,
      message:
        'asked Emby to rescan /media/shows/The Larchwood Files/Season 01/The Larchwood Files - S01E09.mkv; Emby has no item for it yet',
    });
  });

  it('asks for a rescan of every library', async () => {
    const c = line.case('refresh-library', { mappings: MAPPINGS });
    const newPath = `/data/shows/${EPISODE}`;
    const originalPath = newPath.replace(/\.mkv$/, '.avi');
    const r = await runFinishRun(refresh, runCtx(c.ctx, { originalPath, newPath }), {
      scope: 'library',
    });
    c.done();
    expect(r).toEqual({ ok: true, message: 'asked Emby to rescan every library' });
  });
});
