import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseArgs, recordedPlugins, recordedTestFiles } from './record.mjs';

it('reads plugins, --line and --all', () => {
  assert.deepEqual(parseArgs(['sonarr']), { plugins: ['sonarr'], line: null, all: false });
  assert.deepEqual(parseArgs(['emby', '--line', '4.10']), {
    plugins: ['emby'],
    line: '4.10',
    all: false,
  });
  assert.deepEqual(parseArgs(['--all']), { plugins: [], line: null, all: true });
  assert.throws(() => parseArgs([]), /usage/);
  assert.throws(() => parseArgs(['--all', 'sonarr']), /usage/);
  assert.throws(() => parseArgs(['sonarr', '--line']), /--line needs a value/);
  assert.throws(() => parseArgs(['sonarr', '--fast']), /unknown option --fast/);
});

it('finds the plugins with a version matrix and their recorded tests', () => {
  const plugins = recordedPlugins();
  assert.ok(plugins.includes('sonarr') && plugins.includes('emby'));
  assert.ok(!plugins.includes('example'));
  assert.deepEqual(recordedTestFiles('sonarr'), ['plugins/sonarr/src/recorded.test.ts']);
});

it('every plugin with a version matrix has a recorder for each of its services', async () => {
  const { readFileSync, existsSync } = await import('node:fs');
  for (const plugin of recordedPlugins()) {
    const url = new URL(`../../plugins/${plugin}/fixtures/versions.json`, import.meta.url);
    for (const service of Object.keys(JSON.parse(readFileSync(url, 'utf8')).services)) {
      assert.ok(
        existsSync(new URL(`./services/${service}.mjs`, import.meta.url)),
        `${plugin}: ${service}`,
      );
    }
  }
});
