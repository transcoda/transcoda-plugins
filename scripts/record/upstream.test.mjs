import assert from 'node:assert/strict';
import { it } from 'node:test';
import { buildsOf, compareVersions, lineOf, plan } from './upstream.mjs';

const SONARR = {
  image: 'linuxserver/sonarr',
  channels: {
    stable: { pointer: 'latest', tag: '^(\\d+\\.\\d+\\.\\d+\\.\\d+)-ls\\d+$' },
    develop: { pointer: 'develop', tag: '^develop-(\\d+\\.\\d+\\.\\d+\\.\\d+)-ls\\d+$' },
  },
  lines: [
    {
      line: '4.0',
      channel: 'stable',
      version: '4.0.20.3014',
      tag: '4.0.20.3014-ls7',
      digest: 'sha256:s20',
    },
    {
      line: '5.0',
      channel: 'develop',
      version: '5.0.0.3041',
      tag: 'develop-5.0.0.3041-ls213',
      digest: 'sha256:d41',
    },
  ],
};
const tag = (name, digest) => ({ name, digest });
const TODAY = [
  tag('latest', 'sha256:s20'),
  tag('4.0.20.3014-ls7', 'sha256:s20'),
  tag('4.0.20.3014-ls6', 'sha256:s20old'),
  tag('4.0.20', 'sha256:s20'),
  tag('develop', 'sha256:d41'),
  tag('develop-5.0.0.3041-ls213', 'sha256:d41'),
];

it('compares versions part by part', () => {
  assert.ok(compareVersions('4.10.2.0', '4.9.5.0') > 0);
  assert.ok(compareVersions('4.0.20.3014', '4.0.20.3014') === 0);
  assert.equal(lineOf('4.10.2.0'), '4.10');
});

it('reads builds from the tags a channel matches, newest first', () => {
  assert.deepEqual(
    buildsOf(SONARR.channels.stable, TODAY).map((b) => b.tag),
    ['4.0.20.3014-ls7', '4.0.20.3014-ls6'],
  );
});

it('changes nothing while every line is on its newest build', () => {
  const { lines, changes } = plan(SONARR, TODAY);
  assert.deepEqual(lines, SONARR.lines);
  assert.deepEqual(changes, []);
});

it('ignores a rebuild of the same version', () => {
  const tags = [
    ...TODAY.slice(1),
    tag('latest', 'sha256:s20ls8'),
    tag('4.0.20.3014-ls8', 'sha256:s20ls8'),
  ];
  assert.deepEqual(plan(SONARR, tags).changes, []);
});

it('moves a line to a newer patch', () => {
  const tags = [
    ...TODAY.filter((t) => t.name !== 'latest'),
    tag('latest', 'sha256:s21'),
    tag('4.0.21.3100-ls1', 'sha256:s21'),
  ];
  const { lines, changes } = plan(SONARR, tags);
  assert.deepEqual(changes, [
    { kind: 'patch', line: '4.0', from: '4.0.20.3014', to: '4.0.21.3100' },
  ]);
  assert.deepEqual(lines[0], {
    line: '4.0',
    channel: 'stable',
    version: '4.0.21.3100',
    tag: '4.0.21.3100-ls1',
    digest: 'sha256:s21',
  });
});

it('never moves a line past what the pointer has (a beta on the same tag scheme)', () => {
  const emby = {
    image: 'emby/embyserver',
    channels: { stable: { pointer: 'latest', tag: '^(\\d+\\.\\d+\\.\\d+\\.\\d+)$' } },
    lines: [
      { line: '4.10', channel: 'stable', version: '4.10.2.0', tag: '4.10.2.0', digest: 'sha256:a' },
    ],
  };
  const tags = [
    tag('latest', 'sha256:a'),
    tag('4.10.2.0', 'sha256:a'),
    tag('4.11.0.21', 'sha256:beta'),
  ];
  assert.deepEqual(plan(emby, tags).changes, []);
});

it('adds the line a pointer moved to, and keeps the older ones', () => {
  const emby = {
    image: 'emby/embyserver',
    channels: { stable: { pointer: 'latest', tag: '^(\\d+\\.\\d+\\.\\d+\\.\\d+)$' } },
    lines: [
      { line: '4.10', channel: 'stable', version: '4.10.2.0', tag: '4.10.2.0', digest: 'sha256:a' },
    ],
  };
  const tags = [
    tag('latest', 'sha256:b'),
    tag('4.10.2.0', 'sha256:a'),
    tag('4.11.1.0', 'sha256:b'),
  ];
  const { lines, changes } = plan(emby, tags);
  assert.deepEqual(changes, [{ kind: 'new', line: '4.11', channel: 'stable', to: '4.11.1.0' }]);
  assert.deepEqual(
    lines.map((l) => [l.line, l.version]),
    [
      ['4.10', '4.10.2.0'],
      ['4.11', '4.11.1.0'],
    ],
  );
});

it('moves a develop line to stable when it is released, and adds the next develop line', () => {
  const tags = [
    tag('latest', 'sha256:s50'),
    tag('5.0.1.3200-ls1', 'sha256:s50'),
    tag('4.0.20.3014-ls7', 'sha256:s20'),
    tag('develop', 'sha256:d51'),
    tag('develop-5.1.0.3300-ls1', 'sha256:d51'),
    tag('develop-5.0.0.3041-ls213', 'sha256:d41'),
  ];
  const { lines, changes } = plan(SONARR, tags);
  assert.deepEqual(changes, [
    { kind: 'channel', line: '5.0', from: 'develop', to: 'stable' },
    { kind: 'new', line: '5.1', channel: 'develop', to: '5.1.0.3300' },
  ]);
  assert.deepEqual(
    lines.map((l) => [l.line, l.channel, l.version]),
    [
      ['4.0', 'stable', '4.0.20.3014'],
      ['5.0', 'stable', '5.0.1.3200'],
      ['5.1', 'develop', '5.1.0.3300'],
    ],
  );
});

it('skips a channel whose pointer it cannot match, and says so', () => {
  const { changes } = plan(
    SONARR,
    TODAY.filter((t) => t.name !== 'develop'),
  );
  assert.deepEqual(changes, [
    { kind: 'skipped', channel: 'develop', why: 'no build matches develop' },
  ]);
});
