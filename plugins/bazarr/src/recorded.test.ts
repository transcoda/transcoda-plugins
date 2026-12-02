// The plugin against real Bazarr answers, once per line in fixtures/versions.json. `pnpm record
// bazarr` runs these same cases against a seeded Bazarr container (with Sonarr and Radarr next to
// it) and saves what it answered (docs/recording.md); a normal run replays those answers and fails
// on any request they lack.
import { coalesceReset } from '@transcoda/plugin-arr-common';
import { serviceLines } from '@transcoda/plugin-test-utils/replay';
import { runBuild, runData, runDecide, runFinishRun, runTest } from '@transcoda/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSubtitlesNow } from './get-subtitles-now.ts';
import { hasSubtitles } from './has-subtitles.ts';
import { integration } from './integration.ts';
import { rescan } from './rescan.ts';
import { subtitlesPresent } from './subtitles-present.ts';
import { buildContext, hookContext, runContext } from './test-util.ts';

// The seeded library (scripts/record/services/bazarr.mjs): Bazarr sees it under /tv and /movies,
// Transcoda under /data/shows and /data/movies.
const MAPPINGS = [
  { remote: '/tv', local: '/data/shows' },
  { remote: '/movies', local: '/data/movies' },
];
const PILOT =
  '/data/shows/The Larchwood Files/Season 01/The Larchwood Files - S01E01 - Pilot WEBDL-1080p.mkv';
const SECOND =
  '/data/shows/The Larchwood Files/Season 01/The Larchwood Files - S01E02 - The Second Door WEBDL-1080p.mkv';
const MOVIE = '/data/movies/The Glass Orchard (2021)/The Glass Orchard (2021) WEBDL-1080p.mkv';

const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'bazarr');

describe.each(lines)('$label', (line) => {
  beforeEach(() => {
    coalesceReset();
    // Replay answers at once, but "Get subtitles now" still waits between its checks.
    if (!line.recording) vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  /** Waits for `p`, moving the fake clock along on replay. */
  async function settle<T>(p: Promise<T>): Promise<T> {
    if (line.recording) return p;
    p.catch(() => {}); // awaited below; keeps a rejection from counting as unhandled meanwhile
    await vi.advanceTimersByTimeAsync(60_000);
    return p;
  }

  it('the connection test passes and reports the version', async () => {
    const c = line.case('integration-test');
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `Bazarr ${line.version} at ${new URL(line.settings.url).origin}`,
      version: line.version,
    });
  });

  it('the connection test reports a wrong API key', async () => {
    const c = line.case('unauthorized', { settings: { apiKey: 'not-the-api-key' } });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({ ok: false, kind: 'unauthorized', message: 'Bazarr rejected the API key' });
  });

  it('lists the subtitle files next to an episode', async () => {
    const c = line.case('episode-subtitles', { mappings: MAPPINGS });
    const r = await runData(hasSubtitles, hookContext(c.ctx, PILOT), {});
    c.done();
    expect(r).toEqual({
      value: { languages: ['deu', 'eng'], forced: true, sdh: false },
      reason: 'The Larchwood Files S01E01: deu, eng (forced)',
    });
  });

  it('lists the subtitle track inside an episode', async () => {
    const c = line.case('embedded-subtitles', { mappings: MAPPINGS });
    const r = await runData(hasSubtitles, hookContext(c.ctx, SECOND), { include: 'embedded' });
    c.done();
    expect(r).toEqual({
      value: { languages: ['fra'], forced: false, sdh: false },
      reason: 'The Larchwood Files S01E02: fra',
    });
  });

  it('finds a movie after looking for an episode, and lists its subtitles', async () => {
    const c = line.case('movie-subtitles', { mappings: MAPPINGS });
    const r = await runData(hasSubtitles, hookContext(c.ctx, MOVIE), {});
    c.done();
    expect(r).toEqual({
      value: { languages: ['eng'], forced: false, sdh: true },
      reason: 'The Glass Orchard: eng (SDH)',
    });
  });

  it('says which language a movie lacks', async () => {
    const c = line.case('subtitles-missing', { mappings: MAPPINGS });
    const r = await runDecide(subtitlesPresent, hookContext(c.ctx, MOVIE), {
      languages: ['eng', 'fra'],
      kind: 'movie',
    });
    c.done();
    expect(r).toMatchObject({ port: 'else', reason: 'Bazarr has no fra subtitle' });
  });

  it('does not know a file outside its libraries', async () => {
    const c = line.case('not-known', { mappings: MAPPINGS });
    const r = await runDecide(subtitlesPresent, hookContext(c.ctx, '/data/elsewhere/a.mkv'), {
      languages: ['eng'],
    });
    c.done();
    expect(r).toMatchObject({ port: 'else', reason: 'Bazarr does not know /data/elsewhere/a.mkv' });
  });

  it('asks for nothing when the language is already there', async () => {
    const c = line.case('already-there', { mappings: MAPPINGS });
    const r = await runBuild(getSubtitlesNow, buildContext(c.ctx, PILOT), {
      languages: ['en'],
      kind: 'series',
    });
    c.done();
    expect(r.reason).toBe('Bazarr already has en');
    expect(c.ctx.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('rescans the series and finds the file listed', async () => {
    const c = line.case('rescan', { mappings: MAPPINGS });
    const r = await runFinishRun(
      rescan,
      runContext(c.ctx, { originalPath: PILOT, newPath: PILOT }),
      { kind: 'series' },
    );
    c.done();
    const remote = PILOT.replace('/data/shows', '/tv');
    expect(r).toEqual({
      ok: true,
      message: `asked Bazarr to rescan The Larchwood Files S01E01; it lists ${remote}`,
    });
  });

  // Last: it asks Bazarr to search. Without a provider it finds nothing, and nothing changes.
  // While recording it really waits the five seconds.
  it('asks for a missing language and reports that none came', { timeout: 30_000 }, async () => {
    const c = line.case('none-found', { mappings: MAPPINGS });
    const r = await settle(
      runBuild(getSubtitlesNow, buildContext(c.ctx, MOVIE), {
        languages: ['de'],
        kind: 'movie',
        waitSeconds: 5,
      }),
    );
    c.done();
    expect(r.reason).toBe('Bazarr found no de subtitle within 5 s; continuing without');
  });
});
