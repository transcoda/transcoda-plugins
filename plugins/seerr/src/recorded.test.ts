// The plugin against real Seerr answers, once per line in fixtures/versions.json. `pnpm record
// seerr` runs these same cases against a Seerr container set up with Jellyfin and one request,
// and saves what it answered (docs/recording.md); a normal run replays those answers and fails on
// any request they lack.
//
// The titles come from the invented TMDB catalogue the recording answers Seerr from
// (scripts/record/stubs/tmdb.mjs): the movies "The Glass Orchard" (2021, requested by "recorder")
// and "Marrow Creek" (2019), and the shows "Marrow Creek" and "The Larchwood Files" (both 2024).
import { serviceLines } from '@transcoda/plugin-test-utils/replay';
import { runData, runDecide, runTest } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { integration } from './integration.ts';
import { isRequested } from './is-requested.ts';
import { request } from './request.ts';
import { dataCtx } from './test-util.ts';

const GLASS_ORCHARD = 2000000001;
const LARCHWOOD = { tmdbId: 2000000004, tvdbId: 2000000001 };

const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'seerr');

describe.each(lines)('$label', (line) => {
  it('the connection test passes and reports the version', async () => {
    const c = line.case('integration-test');
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({
      ok: true,
      message: `Seerr ${line.version} at ${new URL(line.settings.url).origin}`,
      version: line.version,
    });
  });

  it('the connection test reports a wrong API key', async () => {
    const c = line.case('unauthorized', { settings: { apiKey: 'not-the-api-key' } });
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toEqual({ ok: false, kind: 'unauthorized', message: 'Seerr rejected the API key' });
  });

  it('finds the request for a movie by its TMDB id', async () => {
    const c = line.case('requested');
    const r = await runData(request, dataCtx(c.ctx, { ids: { tmdbId: GLASS_ORCHARD } }), {
      kind: 'movie',
    });
    c.done();
    expect(r.value).toMatchObject({ requested: true, requestedBy: 'recorder' });
    // The day of the recording there; a fixed placeholder on replay.
    const at = (r.value as { requestedAt: string }).requestedAt;
    expect(Number.isNaN(Date.parse(at))).toBe(false);
    expect(r.reason).toBe(`The Glass Orchard: requested by recorder on ${at.slice(0, 10)}`);
  });

  it('sends a requested title to Yes, with who asked for it', async () => {
    const c = line.case('requested-condition');
    const r = await runDecide(isRequested, dataCtx(c.ctx, { ids: { tmdbId: GLASS_ORCHARD } }), {});
    c.done();
    expect(r).toMatchObject({ port: 'pass', findings: { requestedBy: 'recorder' } });
  });

  it('a show nobody requested, by its ids', async () => {
    const c = line.case('not-requested');
    const r = await runData(request, dataCtx(c.ctx, { ids: LARCHWOOD }), {});
    c.done();
    expect(r).toEqual({
      value: { requested: false, requestedBy: '', requestedAt: '' },
      reason: 'The Larchwood Files: not requested in Seerr',
    });
  });

  it('finds a movie by title and year', async () => {
    const c = line.case('title-and-year');
    const r = await runData(request, dataCtx(c.ctx, { title: 'Marrow Creek (2019)' }), {});
    c.done();
    expect(r).toEqual({
      value: { requested: false, requestedBy: '', requestedAt: '' },
      reason: 'Marrow Creek: not requested in Seerr',
    });
  });

  it('finds a requested movie by title alone, and says so', async () => {
    const c = line.case('title-only');
    const r = await runData(request, dataCtx(c.ctx, { title: 'The Glass Orchard' }), {});
    c.done();
    expect(r.value).toMatchObject({ requested: true, requestedBy: 'recorder' });
    expect(r.reason).toMatch(
      /^The Glass Orchard: requested by recorder on \d{4}-\d{2}-\d{2} \(matched by title, no year\)$/,
    );
  });

  it('does not guess between a movie and a show of the same title', async () => {
    const c = line.case('title-ambiguous');
    const r = await runData(request, dataCtx(c.ctx, { title: 'Marrow Creek' }), {});
    c.done();
    expect(r).toEqual({
      value: { requested: 'unknown', requestedBy: 'unknown', requestedAt: 'unknown' },
      reason:
        'Seerr search for "Marrow Creek": 2 matches (no year given); connect ids from Sonarr or Radarr',
    });
  });

  it('a TMDB id nobody knows', async () => {
    const c = line.case('unknown-id');
    const r = await runData(request, dataCtx(c.ctx, { ids: { tmdbId: 2000000099 } }), {
      kind: 'movie',
    });
    c.done();
    expect(r.reason).toBe(
      'Seerr could not load TMDB id 2000000099 (unknown id, or TMDB unreachable)',
    );
  });
});
