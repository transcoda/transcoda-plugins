// The plugin against real Radarr answers, once per line in fixtures/versions.json. `pnpm record
// radarr` runs these same cases against a seeded Radarr container and saves what it answered
// (docs/recording.md); a normal run replays those answers and fails on any request they lack.
import { coalesceReset } from '@transcoda/plugin-arr-common';
import { type Line, serviceLines } from '@transcoda/plugin-test-utils/replay';
import { fakeHookContext, runData, runFinishRun, runTest } from '@transcoda/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { integration } from './integration.ts';
import { originalLanguage } from './original-language.ts';
import { rescan } from './rescan.ts';
import { runContext } from './test-util.ts';

// The seeded library (scripts/record/services/radarr.mjs): Radarr sees it under /movies,
// Transcoda under /data/movies.
const MAPPINGS = [{ remote: '/movies', local: '/data/movies' }];
const MOVIE = 'The Glass Orchard (2021)/The Glass Orchard (2021) WEBDL-1080p.mkv';

const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'radarr');

const dataCtx = (plugin: ReturnType<Line['case']>['ctx'], path: string) =>
  fakeHookContext({
    plugin,
    file: { path, sizeBytes: 1, mtime: '2026-10-17T00:00:00.000Z', nlink: 1 },
  });

describe.each(lines)('$label', (line) => {
  beforeEach(() => {
    coalesceReset();
    // Replay answers at once, but the rescan's poll still waits between requests.
    if (!line.recording) vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  /** Waits for `p`, moving the fake clock along on replay. */
  async function settle<T>(p: Promise<T>): Promise<T> {
    if (line.recording) return p;
    p.catch(() => {}); // awaited below; keeps a rejection from counting as unhandled meanwhile
    await vi.advanceTimersByTimeAsync(300_000);
    return p;
  }

  it('the connection test passes and reports the version', async () => {
    const c = line.case('integration-test');
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `Radarr ${line.version} at ${new URL(line.settings.url).origin}`,
      version: line.version,
    });
  });

  it('the connection test reports a wrong API key', async () => {
    const c = line.case('unauthorized', { settings: { apiKey: 'not-the-api-key' } });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toMatchObject({ ok: false, kind: 'unauthorized' });
  });

  it('reads the original language, title and ids of a movie', async () => {
    const c = line.case('original-language', { mappings: MAPPINGS });
    const r = await runData(originalLanguage, dataCtx(c.ctx, `/data/movies/${MOVIE}`), {});
    c.done();
    expect(r.value).toEqual({
      language: 'jpn',
      title: 'The Glass Orchard (2021)',
      ids: { tmdbId: 2000000001 },
    });
  });

  it('names the root folders for a path outside them', async () => {
    const c = line.case('not-known', { mappings: MAPPINGS });
    const r = await runData(originalLanguage, dataCtx(c.ctx, '/data/elsewhere/a.mkv'), {});
    c.done();
    expect(r.reason).toBe(
      'Radarr does not know /data/elsewhere/a.mkv, which is outside its root folders (/movies): add a path mapping in the Radarr settings',
    );
  });

  it('rescans the movie and finds the file listed', async () => {
    const c = line.case('rescan', { mappings: MAPPINGS });
    const path = `/data/movies/${MOVIE}`;
    const r = await settle(
      runFinishRun(rescan, runContext(c.ctx, { originalPath: path, newPath: path }), {
        timeoutSeconds: 60,
      }),
    );
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `Radarr lists /movies/${MOVIE} (The Glass Orchard (2021))`,
      output: 'listed',
    });
  });
});
