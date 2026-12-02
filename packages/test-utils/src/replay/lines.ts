// One entry per line of a service's version matrix. A test asks a line for a recorded case and
// gets a plugin context whose fetch replays that line's fixture strictly; under `pnpm record` the
// same context talks to the real service and the case is saved as the fixture instead.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import type { PluginFetchInput } from '@transcoda/sdk';
import { type FakePluginContext, fakePluginContext } from '@transcoda/sdk/testing';

type PathMapping = NonNullable<
  NonNullable<Parameters<typeof fakePluginContext>[0]>['mappings']
>[number];

import { answer, type RawAnswer, send } from './live.ts';
import { loadMatrix, type NormalizeRules, type ServiceMatrix } from './matrix.ts';
import {
  type Interaction,
  type JsonValue,
  type LiveValues,
  Normalizer,
  restore,
} from './normalize.ts';

/** The environment `scripts/record/record.mjs` sets while it records one line. */
export const RECORD_ENV = {
  service: 'TRANSCODA_RECORD_SERVICE',
  line: 'TRANSCODA_RECORD_LINE',
  url: 'TRANSCODA_RECORD_URL',
  apiKey: 'TRANSCODA_RECORD_API_KEY',
} as const;

export interface Fixture {
  service: string;
  line: string;
  case: string;
  interactions: Interaction[];
}

export interface CaseOptions {
  /** Settings on top of the line's `url` and `apiKey` (an `apiKey` here replaces the line's). */
  settings?: Record<string, JsonValue>;
  mappings?: PathMapping[];
  /**
   * The Transcoda release whose plugin host shapes the answers, e.g. `'0.12.0'`; left out, the
   * newest (core's `main`). Hosts differ in what a plugin sees of some answers (`answer` in
   * live.ts), and a plugin runs on every release its SDK range allows, so a case can pin what an
   * older host hands it.
   */
  core?: string;
}

export interface RecordedCase {
  /** The plugin context to run the node, trigger or integration test with. */
  ctx: FakePluginContext;
  /**
   * Ends the case. Recording: normalizes and saves the fixture. Replay: fails when a request had no
   * recorded answer or a recorded request was never made.
   */
  done(): void;
}

export interface Line {
  service: string;
  /** The minor line, e.g. `4.0`. */
  line: string;
  /** The exact build the line is pinned to, e.g. `4.0.20.3014`. */
  version: string;
  /** `Sonarr 4.0.20.3014`, for test names and failures. */
  label: string;
  /** True while `pnpm record` records this line against a real service. */
  recording: boolean;
  /** `url` and `apiKey` for the plugin: the container's while recording, invented ones on replay. */
  settings: { url: string; apiKey: string };
  case(name: string, opts?: CaseOptions): RecordedCase;
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    typeof x === 'object' && x !== null && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)))
      : x,
  ) ?? 'undefined';

/**
 * The lines of `service` in the plugin's `fixtures/versions.json`: every line on a normal test
 * run, only the line being recorded under `pnpm record`.
 *
 * ```ts
 * const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'sonarr');
 * describe.each(lines)('$label', (line) => { ... });
 * ```
 */
export function serviceLines(fixturesDir: URL, service: string): Line[] {
  const matrix = loadMatrix(fixturesDir).services[service];
  if (matrix === undefined) {
    throw new Error(`${fixturesDir.pathname}versions.json has no service "${service}"`);
  }
  const env = process.env;
  const recordingLine =
    env[RECORD_ENV.line] !== undefined && env[RECORD_ENV.service] === service
      ? env[RECORD_ENV.line]
      : undefined;
  if (env[RECORD_ENV.line] !== undefined && recordingLine === undefined) return [];
  const title = matrix.title ?? service;
  return matrix.lines
    .filter((pin) => recordingLine === undefined || pin.line === recordingLine)
    .map((pin) => {
      const recording = recordingLine !== undefined;
      const settings = recording
        ? { url: required(RECORD_ENV.url), apiKey: required(RECORD_ENV.apiKey) }
        : { url: `http://${service}.example.invalid`, apiKey: `replay-key-${service}` };
      const line: Line = {
        service,
        line: pin.line,
        version: pin.version,
        label: `${title} ${pin.version}`,
        recording,
        settings,
        case: (name, opts = {}) => {
          const dir = new URL(`${service}/${pin.line}/`, fixturesDir);
          const ctx = fakePluginContext({
            settings: { ...settings, ...opts.settings },
            ...(opts.mappings === undefined ? {} : { mappings: opts.mappings }),
          });
          const live: LiveValues = {
            baseUrl: settings.url,
            apiKey: settings.apiKey,
            version: pin.version,
          };
          return recording
            ? recordCase(ctx, dir, { service, line: pin.line, case: name }, matrix, live, opts.core)
            : replayCase(ctx, dir, { service, line: pin.line, case: name }, line, live, opts.core);
        },
      };
      return line;
    });
}

function required(name: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') throw new Error(`${name} must be set while recording`);
  return v;
}

type CaseId = Omit<Fixture, 'interactions'>;

function recordCase(
  ctx: FakePluginContext,
  dir: URL,
  id: CaseId,
  matrix: ServiceMatrix,
  live: LiveValues,
  core: string | undefined,
): RecordedCase {
  const raw: { input: PluginFetchInput; answer: RawAnswer }[] = [];
  ctx.fetch = async (input) => {
    ctx.calls.push(input);
    const got = await send(input);
    raw.push({ input, answer: got });
    return answer(got, input.accept, core);
  };
  return {
    ctx,
    done() {
      const normalizer = new Normalizer(matrix.normalize ?? ({} as NormalizeRules), live);
      const fixture: Fixture = {
        ...id,
        interactions: raw.map((r) => normalizer.interaction(r.input, r.answer)),
      };
      mkdirSync(dir, { recursive: true });
      writeFileSync(new URL(`${id.case}.json`, dir), `${JSON.stringify(fixture, null, 2)}\n`);
    },
  };
}

function replayCase(
  ctx: FakePluginContext,
  dir: URL,
  id: CaseId,
  line: Line,
  live: LiveValues,
  core: string | undefined,
): RecordedCase {
  const file = new URL(`${id.case}.json`, dir);
  const where = `fixtures/${id.service}/${id.line}/${id.case}.json`;
  const rerecord = `record it with \`pnpm record <plugin> --line ${id.line}\` (docs/recording.md)`;
  let fixture: Fixture | null = null;
  const load = (): Fixture => {
    if (fixture === null) {
      if (!existsSync(file)) {
        throw new Error(`${line.label}: no recording of case "${id.case}" (${where}); ${rerecord}`);
      }
      fixture = JSON.parse(readFileSync(file, 'utf8')) as Fixture;
    }
    return fixture;
  };
  // Replay requests are put in the recorded form (path below the base, placeholders for the
  // replay's own key and version) before they are compared.
  const normalizer = new Normalizer({}, live);
  const used = new Set<number>();
  const misses: string[] = [];
  ctx.fetch = async (input) => {
    ctx.calls.push(input);
    const method = input.method ?? 'GET';
    const path = normalizer.path(input.url);
    const body =
      input.body === undefined
        ? undefined
        : normalizer.json(input.body, new Set(), undefined, false);
    const { interactions } = load();
    const index = interactions.findIndex(
      (it, i) =>
        !used.has(i) &&
        it.request.method === method &&
        it.request.path === path &&
        canonical(it.request.body) === canonical(body),
    );
    const found = interactions[index];
    if (found === undefined) {
      const samePath = interactions.some(
        (it) => it.request.method === method && it.request.path === path,
      );
      const why = samePath ? ' (recorded with another body, or fewer times)' : '';
      const msg = `${line.label}: unrecorded request ${method} ${path}${why} in case "${id.case}" (${where}); ${rerecord}`;
      misses.push(msg);
      throw new Error(msg);
    }
    used.add(index);
    const auth =
      found.request.auth === undefined ? undefined : restore(found.request.auth as JsonValue, live);
    if (!isDeepStrictEqual(auth, input.auth)) {
      const msg = `${line.label}: ${method} ${path} was recorded with auth ${canonical(found.request.auth)} but sent ${canonical(input.auth === undefined ? undefined : normalizer.json(input.auth as JsonValue, new Set(), undefined, false))} (${where})`;
      misses.push(msg);
      throw new Error(msg);
    }
    const { response } = found;
    const text =
      response.body === undefined
        ? String(restore(response.text ?? '', live))
        : JSON.stringify(restore(response.body, live));
    return answer(
      { status: response.status, contentType: response.headers['content-type'] ?? null, text },
      input.accept,
      core,
    );
  };
  return {
    ctx,
    done() {
      const first = misses[0];
      if (first !== undefined) throw new Error(first);
      const { interactions } = load();
      const unused = interactions
        .filter((_, i) => !used.has(i))
        .map((it) => `${it.request.method} ${it.request.path}`);
      if (unused.length > 0) {
        throw new Error(
          `${line.label}: case "${id.case}" recorded requests the plugin no longer makes: ${unused.join(', ')} (${where}); ${rerecord}`,
        );
      }
    },
  };
}
