import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordedPlugins } from './record.mjs';
import { scanPaths, scanText } from './secret-scan.mjs';

const whats = (text, literals) => scanText(text, literals).map((f) => f.what);

it('every committed recording is clean', () => {
  const dirs = recordedPlugins().map((p) =>
    fileURLToPath(new URL(`../../plugins/${p}/fixtures`, import.meta.url)),
  );
  assert.ok(dirs.length > 0);
  assert.deepEqual(scanPaths(dirs), []);
});

it('passes the placeholders normalizing writes', () => {
  const text = JSON.stringify({
    key: '{{apiKey}}',
    ServerId: '00000000000000000000000000000003',
    guid: '00000000-0000-0000-0000-000000000001',
    twelfth: '00000000000000000000000000000012',
    guid12: '00000000-0000-0000-0000-000000000123',
    zero: '00000000000000000000000000000000',
    at: '2000-01-01T00:00:00Z',
    ip: '192.0.2.10',
    local: '127.0.0.1',
    broadcast: '255.255.255.255',
    version: '4.0.20.3014',
    path: '/tv/The Larchwood Files/Season 01/The Larchwood Files - S01E01 - Pilot WEBDL-1080p.mkv',
    option: 'EnableMarkerDetectionDuringLibraryScan',
  });
  assert.deepEqual(scanText(text), []);
});

it('finds keys, tokens and machine details', () => {
  assert.deepEqual(whats('"key":"0f3c9a8e7d6b5a4c3b2a19f8e7d6c5b4"'), ['hex key']);
  assert.deepEqual(whats('"id":"8df1ce92-e0b2-4c57-a5c3-cb1a997442f9"'), ['guid']);
  assert.deepEqual(whats('"t":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0"'), [
    'JSON web token',
  ]);
  assert.deepEqual(whats('Authorization: Bearer abcdefghijklmnop'), ['authorization value']);
  assert.deepEqual(whats('"t":"ghp_abcdefghijklmnopqrstuvwxyz"'), ['token prefix']);
  assert.deepEqual(whats('"mac":"5E:77:41:D6:2A:60"'), ['MAC address']);
  assert.deepEqual(whats('"p":"/Users/someone/media"'), ['home directory']);
  assert.deepEqual(whats('"ip":"172.17.0.2"'), ['IP address']);
  assert.deepEqual(whats('"ip":"8.8.8.8"'), ['IP address']);
  assert.deepEqual(whats('"t":"Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z"'), ['token-like string']);
});

it("finds an exact value it was given, such as the recording's own key", () => {
  assert.deepEqual(whats('"k":"live-key-123"', ['live-key-123']), ['recorded secret']);
  // A short one (a host name) only as a whole word.
  assert.deepEqual(whats('{"host":"nas"}', ['nas']), ['recorded secret']);
  assert.deepEqual(whats('{"title":"The Dynasty"}', ['nas']), []);
  assert.deepEqual(whats('"k":"ab"', ['ab']), []);
});
