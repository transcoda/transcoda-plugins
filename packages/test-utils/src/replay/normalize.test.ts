import { describe, expect, it } from 'vitest';
import type { RawAnswer } from './live.ts';
import {
  fixedTimestamp,
  Normalizer,
  PLACEHOLDER,
  restore,
  stripTrailingSlashes,
} from './normalize.ts';

const LIVE = {
  baseUrl: 'http://127.0.0.1:49153',
  apiKey: '0f3c9a8e7d6b5a4c3b2a19f8e7d6c5b4',
  version: '4.0.20.3014',
};
const json = (body: unknown, status = 200): RawAnswer => ({
  status,
  contentType: 'application/json; charset=utf-8',
  text: JSON.stringify(body),
});
const get = (path: string) => ({ url: `${LIVE.baseUrl}${path}`, method: 'GET' as const });

describe('fixedTimestamp', () => {
  it('keeps the shape: separator, fraction digits and zone', () => {
    expect(fixedTimestamp('2026-12-02T01:28:01Z')).toBe('2000-01-01T00:00:00Z');
    expect(fixedTimestamp('2026-12-02T01:30:14.0000000Z')).toBe('2000-01-01T00:00:00.0000000Z');
    expect(fixedTimestamp('2026-12-02 01:30:14+02:00')).toBe('2000-01-01 00:00:00+02:00');
    // Python's log lines (Apprise) put a comma before the fraction.
    expect(fixedTimestamp('2026-12-02 02:22:21,257')).toBe('2000-01-01 00:00:00,000');
    expect(fixedTimestamp('2026-12-02')).toBeNull();
    expect(fixedTimestamp('aired 2026-12-02T01:28:01Z')).toBeNull();
  });
});

describe('Normalizer', () => {
  it('keeps the path below the base and the auth with the key as a placeholder', () => {
    const n = new Normalizer({}, LIVE);
    const it = n.interaction(
      {
        ...get('/api/v3/system/status'),
        auth: { header: { name: 'X-Api-Key', value: LIVE.apiKey } },
      },
      json({ version: LIVE.version, appData: '/config' }),
    );
    expect(it.request).toEqual({
      method: 'GET',
      path: '/api/v3/system/status',
      auth: { header: { name: 'X-Api-Key', value: PLACEHOLDER.apiKey } },
    });
    expect(it.response).toEqual({
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: { version: PLACEHOLDER.version, appData: '/config' },
    });
  });

  it('replaces the key, the base, the host and the version inside longer strings', () => {
    const n = new Normalizer({}, LIVE);
    expect(n.text(`see ${LIVE.baseUrl}/x?apikey=${LIVE.apiKey}`)).toBe(
      `see ${PLACEHOLDER.base}/x?apikey=${PLACEHOLDER.apiKey}`,
    );
    expect(n.text('127.0.0.1:49153')).toBe(PLACEHOLDER.host);
    expect(n.text(`Sonarr ${LIVE.version}-ls7`)).toBe(`Sonarr ${PLACEHOLDER.version}-ls7`);
  });

  it('maps hex ids and GUIDs to numbered placeholders of the same shape, the same each time', () => {
    const n = new Normalizer({}, LIVE);
    const a = 'c07a9c11fe97439187fae19e7b066cce';
    const g = '8DF1CE92-E0B2-4C57-A5C3-CB1A997442F9';
    expect(n.text(a)).toBe('00000000000000000000000000000001');
    expect(n.text(g)).toBe('00000000-0000-0000-0000-000000000002');
    expect(n.text(`${a}/${a}`)).toBe(
      '00000000000000000000000000000001/00000000000000000000000000000001',
    );
    expect(n.text('00000000000000000000000000000000')).toBe('00000000000000000000000000000000');
  });

  it('leaves its own numbered placeholders as they are, past the eleventh', () => {
    const n = new Normalizer({}, LIVE);
    const hex = (i: number) => `${'a'.repeat(28)}${String(i).padStart(4, '0')}`;
    const placeholders = Array.from({ length: 13 }, (_, i) => n.text(hex(i + 1)));
    expect(placeholders[11]).toBe('00000000000000000000000000000012');
    // Replay normalizes the plugin's request with a fresh normalizer: the placeholder must survive.
    const fresh = new Normalizer({}, LIVE);
    for (const p of placeholders) expect(fresh.text(p)).toBe(p);
    expect(fresh.text('00000000-0000-0000-0000-000000000123')).toBe(
      '00000000-0000-0000-0000-000000000123',
    );
  });

  it('maps addresses to documentation addresses and keeps loopback and broadcast', () => {
    const n = new Normalizer({}, LIVE);
    expect(n.text('http://172.17.0.2:8096')).toBe('http://192.0.2.10:8096');
    expect(n.text('10.0.0.7 and 172.17.0.2')).toBe('192.0.2.11 and 192.0.2.10');
    expect(n.text('127.0.0.1 255.255.255.255 192.0.2.99')).toBe(
      '127.0.0.1 255.255.255.255 192.0.2.99',
    );
    expect(n.text('1.2.3.400')).toBe('1.2.3.400');
  });

  it('replaces volatile values by type, leaves out omitted keys and sorts unordered lists', () => {
    const n = new Normalizer(
      {
        volatile: ['startTime', 'uptime', 'pending', 'info'],
        omit: ['message'],
        unordered: ['tags'],
      },
      LIVE,
    );
    const it = n.interaction(
      get('/x'),
      json({
        startTime: 'yesterday',
        uptime: 42,
        pending: true,
        info: { a: 1 },
        message: 'Scanning',
        tags: ['b', 'a'],
        nested: [{ message: 'gone', startTime: 'x' }],
      }),
    );
    expect(it.response.body).toEqual({
      startTime: PLACEHOLDER.volatile,
      uptime: 0,
      pending: false,
      info: null,
      tags: ['a', 'b'],
      nested: [{ startTime: PLACEHOLDER.volatile }],
    });
  });

  it('keeps the answer as text when it is not JSON, and an empty answer as ""', () => {
    const n = new Normalizer({}, LIVE);
    const text = n.interaction(get('/x'), {
      status: 401,
      contentType: 'text/plain',
      text: 'Access token is invalid',
    });
    expect(text.response).toEqual({
      status: 401,
      headers: { 'content-type': 'text/plain' },
      text: 'Access token is invalid',
    });
    const empty = n.interaction(get('/x'), { status: 204, contentType: null, text: '' });
    expect(empty.response).toEqual({ status: 204, headers: {}, text: '' });
  });

  it('gives generated ids placeholders and follows them into later paths and id parameters', () => {
    const n = new Normalizer({ ids: [{ keys: ['Id', 'ItemId', 'ParentId'] }] }, LIVE);
    const folders = n.interaction(
      get('/emby/Library'),
      json({ Items: [{ ItemId: '12', Name: 'Shows' }] }),
    );
    expect(folders.response.body).toEqual({ Items: [{ ItemId: '1001', Name: 'Shows' }] });
    const children = n.interaction(
      get('/emby/Items?ParentId=12&Fields=Path&Limit=12'),
      json({ Items: [{ Id: '37', ParentId: '12' }] }),
    );
    expect(children.request.path).toBe('/emby/Items?ParentId=1001&Fields=Path&Limit=12');
    expect(children.response.body).toEqual({ Items: [{ Id: '1002', ParentId: '1001' }] });
    const refresh = n.interaction(
      { url: `${LIVE.baseUrl}/emby/Items/37/Refresh?Ids=12,37,99`, method: 'POST' },
      { status: 204, contentType: null, text: '' },
    );
    expect(refresh.request.path).toBe('/emby/Items/1002/Refresh?Ids=1001%2C1002%2C99');
  });

  it('learns ids only from answers to the paths a rule names, and keeps their type', () => {
    const n = new Normalizer({ ids: [{ path: '^/api/v3/command', keys: ['id'] }] }, LIVE);
    const series = n.interaction(get('/api/v3/series'), json([{ id: 1 }]));
    expect(series.response.body).toEqual([{ id: 1 }]);
    const cmd = n.interaction(
      {
        url: `${LIVE.baseUrl}/api/v3/command`,
        method: 'POST',
        body: { name: 'RescanSeries', seriesId: 1 },
      },
      json({ id: 4242, status: 'queued' }, 201),
    );
    expect(cmd.request.body).toEqual({ name: 'RescanSeries', seriesId: 1 });
    expect(cmd.response.body).toEqual({ id: 1001, status: 'queued' });
    expect(n.interaction(get('/api/v3/command/4242'), json({ id: 4242 })).request.path).toBe(
      '/api/v3/command/1001',
    );
  });

  it('sorts an unordered list before numbering its ids, so either order records the same', () => {
    const rules = {
      ids: [{ keys: ['ItemId', 'Id'] }],
      unordered: ['Items'],
    };
    const movies = { Name: 'Movies', ItemId: 'f00d', Guid: 'c07a9c11fe97439187fae19e7b066cce' };
    const shows = { Name: 'Shows', ItemId: 'beef', Guid: '8df1ce92e0b24c57a5c3cb1a997442f9' };
    const record = (items: (typeof movies)[]) => {
      const n = new Normalizer(rules, LIVE);
      return JSON.stringify([
        n.interaction(get('/Library'), json({ Items: items })),
        n.interaction(get('/Items?parentId=beef'), json({ Items: [{ Id: '37' }] })),
      ]);
    };
    const forward = record([movies, shows]);
    expect(record([shows, movies])).toBe(forward);
    const [library, children] = JSON.parse(forward) as {
      request: { path: string };
      response: { body: { Items: { Name: string; ItemId: string }[] } };
    }[];
    expect(library?.response.body.Items.map((i) => [i.Name, i.ItemId])).toEqual([
      ['Movies', 'id-1001'],
      ['Shows', 'id-1002'],
    ]);
    expect(children?.request.path).toBe('/Items?parentId=id-1002');
  });

  it('sorts a whole answer that is a list when an unordered rule names its path', () => {
    const rules = {
      ids: [{ keys: ['ItemId'] }],
      unordered: [{ path: '^/Library/VirtualFolders$' }],
    };
    const shows = { Name: 'Shows', ItemId: '7' };
    const movies = { Name: 'Movies', ItemId: '9' };
    const n = new Normalizer(rules, LIVE);
    expect(
      n.interaction(get('/Library/VirtualFolders'), json([shows, movies])).response.body,
    ).toEqual([
      { Name: 'Movies', ItemId: '1001' },
      { Name: 'Shows', ItemId: '1002' },
    ]);
    // Only on that path: another list answer keeps its order.
    expect(n.interaction(get('/Library/Other'), json(['b', 'a'])).response.body).toEqual([
      'b',
      'a',
    ]);
  });

  it('sorts keyed lists named by a path-scoped rule only in answers to that path', () => {
    const n = new Normalizer({ unordered: [{ path: '^/a$', keys: ['tags'] }] }, LIVE);
    expect(n.interaction(get('/a'), json({ tags: ['b', 'a'] })).response.body).toEqual({
      tags: ['a', 'b'],
    });
    expect(n.interaction(get('/b'), json({ tags: ['b', 'a'] })).response.body).toEqual({
      tags: ['b', 'a'],
    });
  });

  it('applies the answer rules to answers only, never to what the plugin sent', () => {
    const n = new Normalizer({ volatile: ['when'], omit: ['message'] }, LIVE);
    const it = n.interaction(
      { url: `${LIVE.baseUrl}/x`, method: 'POST', body: { when: 'now', message: 'hi' } },
      json({ when: 'now', message: 'hi' }),
    );
    expect(it.request.body).toEqual({ when: 'now', message: 'hi' });
    expect(it.response.body).toEqual({ when: PLACEHOLDER.volatile });
  });
});

describe('restore', () => {
  it('puts the replay values where the placeholders are', () => {
    const replay = {
      baseUrl: 'http://sonarr.example.invalid',
      apiKey: 'replay-key',
      version: '4.0.20.3014',
    };
    expect(
      restore(
        {
          v: `Sonarr ${PLACEHOLDER.version}`,
          k: [PLACEHOLDER.apiKey],
          u: `${PLACEHOLDER.base}/api`,
          h: PLACEHOLDER.host,
          n: 3,
        },
        replay,
      ),
    ).toEqual({
      v: 'Sonarr 4.0.20.3014',
      k: ['replay-key'],
      u: 'http://sonarr.example.invalid/api',
      h: 'sonarr.example.invalid',
      n: 3,
    });
  });
});

describe('stripTrailingSlashes', () => {
  it('drops trailing slashes only', () => {
    expect(stripTrailingSlashes('http://a.invalid/x//')).toBe('http://a.invalid/x');
    expect(stripTrailingSlashes('///')).toBe('');
    expect(stripTrailingSlashes('a/b')).toBe('a/b');
  });

  it('handles a long run of slashes quickly', () => {
    const many = `http://a.invalid${'/'.repeat(200_000)}x${'/'.repeat(200_000)}`;
    const start = performance.now();
    expect(stripTrailingSlashes(many)).toBe(`http://a.invalid${'/'.repeat(200_000)}x`);
    new Normalizer({}, { baseUrl: many, apiKey: '', version: '' });
    restore('{{base}}', { baseUrl: many, apiKey: '', version: '' });
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
