import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchErrorKind } from '@transcoda/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Fixture, RECORD_ENV, serviceLines } from './lines.ts';
import type { VersionMatrix } from './matrix.ts';

// Recording sends real requests through live.ts; here it answers from a script instead.
const sent: { url: string }[] = [];
vi.mock('./live.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./live.ts')>();
  return {
    ...real,
    send: async (input: { url: string }) => {
      sent.push(input);
      return {
        status: 200,
        contentType: 'application/json',
        text: JSON.stringify({
          version: '4.0.20.3014',
          key: 'live-key-0123456789',
          at: '2026-12-01T10:00:00Z',
        }),
      };
    },
  };
});

const MATRIX: VersionMatrix = {
  services: {
    sonarr: {
      title: 'Sonarr',
      image: 'linuxserver/sonarr',
      channels: { stable: { pointer: 'latest', tag: '^(\\d+\\.\\d+\\.\\d+\\.\\d+)-ls\\d+$' } },
      lines: [
        {
          line: '4.0',
          channel: 'stable',
          version: '4.0.20.3014',
          tag: '4.0.20.3014-ls7',
          digest: 'sha256:a',
        },
        {
          line: '5.0',
          channel: 'stable',
          version: '5.0.1.100',
          tag: '5.0.1.100-ls1',
          digest: 'sha256:b',
        },
      ],
    },
  },
};

const AUTH = { header: { name: 'X-Api-Key', value: '{{apiKey}}' } };
const fixture = (interactions: Fixture['interactions']): Fixture => ({
  service: 'sonarr',
  line: '4.0',
  case: 'status',
  interactions,
});
const STATUS = {
  request: { method: 'GET', path: '/api/v3/system/status', auth: AUTH },
  response: {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: { appName: 'Sonarr', version: '{{version}}' },
  },
};

let dir: string;
let fixtures: URL;

function write(line: string, f: Fixture) {
  mkdirSync(join(dir, 'sonarr', line), { recursive: true });
  writeFileSync(join(dir, 'sonarr', line, `${f.case}.json`), JSON.stringify(f));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'replay-'));
  fixtures = pathToFileURL(`${dir}/`);
  writeFileSync(join(dir, 'versions.json'), JSON.stringify(MATRIX));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.values(RECORD_ENV)) delete process.env[name];
  sent.length = 0;
});

describe('serviceLines on a normal run', () => {
  it('gives every line, with invented settings and its pinned version', () => {
    const lines = serviceLines(fixtures, 'sonarr');
    expect(lines.map((l) => [l.label, l.line, l.recording])).toEqual([
      ['Sonarr 4.0.20.3014', '4.0', false],
      ['Sonarr 5.0.1.100', '5.0', false],
    ]);
    expect(lines[0]?.settings).toEqual({
      url: 'http://sonarr.example.invalid',
      apiKey: 'replay-key-sonarr',
    });
  });

  it('fails for a service the matrix does not list', () => {
    expect(() => serviceLines(fixtures, 'radarr')).toThrow('has no service "radarr"');
  });

  it('replays the recorded answer with the placeholders filled in', async () => {
    write('4.0', fixture([STATUS]));
    const [line] = serviceLines(fixtures, 'sonarr');
    if (line === undefined) throw new Error('no line');
    const c = line.case('status');
    const res = await c.ctx.fetch({
      url: `${line.settings.url}/api/v3/system/status`,
      auth: { header: { name: 'X-Api-Key', value: line.settings.apiKey } },
      accept: 'json',
    });
    expect(res).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: { appName: 'Sonarr', version: '4.0.20.3014' },
    });
    expect(() => c.done()).not.toThrow();
    expect(sent).toEqual([]);
  });

  it('fails an unrecorded request, naming the service version, the method and the path', async () => {
    write('4.0', fixture([STATUS]));
    const [line] = serviceLines(fixtures, 'sonarr');
    if (line === undefined) throw new Error('no line');
    const c = line.case('status');
    const call = c.ctx.fetch({ url: `${line.settings.url}/api/v3/series?id=3`, method: 'GET' });
    await expect(call).rejects.toThrow(
      'Sonarr 4.0.20.3014: unrecorded request GET /api/v3/series?id=3 in case "status"',
    );
    // Not a fetch error, so the plugin cannot take it for an unreachable service.
    expect(fetchErrorKind(await call.catch((e: unknown) => e))).toBeNull();
    expect(() => c.done()).toThrow('unrecorded request GET /api/v3/series?id=3');
  });

  it('answers a request as often as it was recorded, and no more', async () => {
    write('4.0', fixture([STATUS]));
    const [line] = serviceLines(fixtures, 'sonarr');
    if (line === undefined) throw new Error('no line');
    const c = line.case('status');
    const req = {
      url: `${line.settings.url}/api/v3/system/status`,
      auth: { header: { name: 'X-Api-Key', value: line.settings.apiKey } },
    };
    await c.ctx.fetch(req);
    await expect(c.ctx.fetch(req)).rejects.toThrow('(recorded with another body, or fewer times)');
  });

  it('fails a request sent with other auth than recorded', async () => {
    write('4.0', fixture([STATUS]));
    const [line] = serviceLines(fixtures, 'sonarr');
    if (line === undefined) throw new Error('no line');
    const c = line.case('status');
    await expect(c.ctx.fetch({ url: `${line.settings.url}/api/v3/system/status` })).rejects.toThrow(
      'was recorded with auth',
    );
  });

  it('fails when the plugin no longer makes a recorded request', () => {
    write('4.0', fixture([STATUS]));
    const [line] = serviceLines(fixtures, 'sonarr');
    if (line === undefined) throw new Error('no line');
    expect(() => line.case('status').done()).toThrow(
      'recorded requests the plugin no longer makes: GET /api/v3/system/status',
    );
  });

  it('names the line and the command to record when a case has no recording', async () => {
    const line = serviceLines(fixtures, 'sonarr')[1];
    if (line === undefined) throw new Error('no line');
    await expect(line.case('status').ctx.fetch({ url: `${line.settings.url}/x` })).rejects.toThrow(
      'Sonarr 5.0.1.100: no recording of case "status" (fixtures/sonarr/5.0/status.json); record it with `pnpm record <plugin> --line 5.0`',
    );
  });

  describe('treats a recorded answer like the host would', () => {
    const TEXT_401 = {
      request: { method: 'GET', path: '/x' },
      response: {
        status: 401,
        headers: { 'content-type': 'text/plain' },
        text: 'Access token is invalid',
      },
    };
    const TEXT_200 = {
      request: { method: 'GET', path: '/z' },
      response: { status: 200, headers: { 'content-type': 'text/html' }, text: '<html>' },
    };
    const EMPTY_204 = {
      request: { method: 'GET', path: '/y' },
      response: { status: 204, headers: {}, text: '' },
    };

    async function replay(core?: string) {
      write('4.0', fixture([TEXT_401, TEXT_200, EMPTY_204]));
      const [line] = serviceLines(fixtures, 'sonarr');
      if (line === undefined) throw new Error('no line');
      const c = line.case('status', core === undefined ? {} : { core });
      const get = (path: string, accept?: 'none') =>
        c.ctx.fetch({ url: `${line.settings.url}${path}`, ...(accept ? { accept } : {}) });
      return { get };
    }

    it('the newest host (0.13.0 and later): an error answer in text keeps its status', async () => {
      const { get } = await replay();
      expect(await get('/x')).toEqual({
        status: 401,
        headers: { 'content-type': 'text/plain' },
        body: 'Access token is invalid',
      });
      // A success that is not the JSON asked for still fails.
      expect(fetchErrorKind(await get('/z').catch((e: unknown) => e))).toBe('failed');
      expect(await get('/y', 'none')).toEqual({ status: 204, headers: {}, body: null });
    });

    it('an older host (before 0.13.0): any answer in text where JSON is wanted fails', async () => {
      const { get } = await replay('0.12.0');
      expect(fetchErrorKind(await get('/x').catch((e: unknown) => e))).toBe('failed');
      expect(fetchErrorKind(await get('/z').catch((e: unknown) => e))).toBe('failed');
    });

    it('reads release names with or without a v', async () => {
      expect(fetchErrorKind(await (await replay('v0.7.0')).get('/x').catch((e) => e))).toBe(
        'failed',
      );
      expect((await (await replay('0.13.0')).get('/x')).status).toBe(401);
      expect((await (await replay('v1.0')).get('/x')).status).toBe(401);
    });
  });
});

describe('serviceLines while recording', () => {
  beforeEach(() => {
    process.env[RECORD_ENV.service] = 'sonarr';
    process.env[RECORD_ENV.line] = '4.0';
    process.env[RECORD_ENV.url] = 'http://127.0.0.1:49153';
    process.env[RECORD_ENV.apiKey] = 'live-key-0123456789';
  });

  it('gives only the line being recorded, with the live settings', () => {
    const lines = serviceLines(fixtures, 'sonarr');
    expect(lines.map((l) => [l.line, l.recording])).toEqual([['4.0', true]]);
    expect(lines[0]?.settings).toEqual({
      url: 'http://127.0.0.1:49153',
      apiKey: 'live-key-0123456789',
    });
  });

  it('gives no lines of a service that is not being recorded', () => {
    process.env[RECORD_ENV.service] = 'emby';
    expect(serviceLines(fixtures, 'sonarr')).toEqual([]);
  });

  it('sends for real and saves the normalized exchange as the fixture', async () => {
    const [line] = serviceLines(fixtures, 'sonarr');
    if (line === undefined) throw new Error('no line');
    const c = line.case('status');
    const res = await c.ctx.fetch({
      url: 'http://127.0.0.1:49153/api/v3/system/status',
      auth: { header: { name: 'X-Api-Key', value: 'live-key-0123456789' } },
    });
    expect(res.body).toEqual({
      version: '4.0.20.3014',
      key: 'live-key-0123456789',
      at: '2026-12-01T10:00:00Z',
    });
    c.done();
    const saved = JSON.parse(
      readFileSync(join(dir, 'sonarr', '4.0', 'status.json'), 'utf8'),
    ) as Fixture;
    expect(saved).toEqual(
      fixture([
        {
          request: { method: 'GET', path: '/api/v3/system/status', auth: AUTH },
          response: {
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: { version: '{{version}}', key: '{{apiKey}}', at: '2000-01-01T00:00:00Z' },
          },
        },
      ]),
    );
  });
});
