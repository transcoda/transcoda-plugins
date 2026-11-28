import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  allowedUrl,
  checkLockfiles,
  checkNpmrc,
  checkPnpmLock,
  checkWorkspace,
} from './check-lockfile.mjs';

const repoRoot = join(fileURLToPath(import.meta.url), '..', '..');
const SHA = '43cbb990910eca37108711aedaa1b939835a1941';
const lock = (...resolutions) =>
  [
    "lockfileVersion: '9.0'",
    'packages:',
    ...resolutions.flatMap((r, i) => [`  pkg${i}@1.0.0:`, `    resolution: ${r}`]),
  ].join('\n');

it('the real lockfile passes', () => assert.deepEqual(checkLockfiles(repoRoot), []));

describe('allowedUrl', () => {
  it('allows the npm registry and a pinned commit of transcoda/.github', () => {
    assert.equal(allowedUrl('https://registry.npmjs.org/semver/-/semver-7.8.6.tgz'), true);
    assert.equal(allowedUrl(`https://codeload.github.com/transcoda/.github/tar.gz/${SHA}`), true);
  });

  it('refuses other hosts, other repositories, branches and plain http', () => {
    for (const url of [
      'https://registry.example.invalid/pkg/-/pkg-1.0.0.tgz',
      'http://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
      'https://registry.npmjs.org.example.invalid/pkg.tgz',
      `https://codeload.github.com/someone/.github/tar.gz/${SHA}`,
      `https://codeload.github.com/transcoda/other/tar.gz/${SHA}`,
      'https://codeload.github.com/transcoda/.github/tar.gz/main',
    ]) {
      assert.equal(allowedUrl(url), false, url);
    }
  });
});

describe('checkPnpmLock', () => {
  it('passes registry and allowed tarball resolutions', () => {
    const text = lock(
      '{integrity: sha512-abc==}',
      `{gitHosted: true, integrity: sha512-def==, tarball: https://codeload.github.com/transcoda/.github/tar.gz/${SHA}}`,
    );
    assert.deepEqual(checkPnpmLock(text), []);
  });

  it('fails a tarball on another host', () => {
    const text = lock(
      '{integrity: sha512-abc==, tarball: https://evil.example.invalid/pkg-1.0.0.tgz}',
    );
    assert.deepEqual(checkPnpmLock(text), [
      'line 4: https://evil.example.invalid/pkg-1.0.0.tgz is not on an allowed host',
      'line 4: tarball https://evil.example.invalid/pkg-1.0.0.tgz is not on an allowed host',
      'line 4: tarball on a package that is not git-hosted',
    ]);
  });

  it('fails git, directory and file resolutions', () => {
    const text = lock(
      '{type: git, repo: https://github.com/someone/pkg.git, commit: 0123456789}',
      '{directory: ../pkg, type: directory}',
      '{integrity: sha512-abc==, tarball: file:pkg-1.0.0.tgz}',
    );
    const problems = checkPnpmLock(text).join('\n');
    assert.match(problems, /line 4: resolution field type \(git\) is not allowed/);
    assert.match(problems, /line 4: resolution field repo/);
    assert.match(problems, /line 6: resolution field directory/);
    assert.match(problems, /line 8: tarball file:pkg-1.0.0.tgz is not on an allowed host/);
  });

  it('fails a tarball on a package that is not git-hosted, even on the registry', () => {
    const text = lock(
      '{integrity: sha512-abc==, tarball: https://registry.npmjs.org/evil/-/evil-1.0.0.tgz}',
      `{integrity: sha512-def==, tarball: https://codeload.github.com/transcoda/.github/tar.gz/${SHA}}`,
      `{gitHosted: false, integrity: sha512-def==, tarball: https://codeload.github.com/transcoda/.github/tar.gz/${SHA}}`,
    );
    assert.deepEqual(checkPnpmLock(text), [
      'line 4: tarball on a package that is not git-hosted',
      'line 6: tarball on a package that is not git-hosted',
      'line 8: tarball on a package that is not git-hosted',
    ]);
  });

  it('fails a resolution without an integrity hash, or one it cannot read', () => {
    const text = lock('{tarball: https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz}', '');
    assert.deepEqual(checkPnpmLock(text), [
      'line 4: tarball on a package that is not git-hosted',
      'line 4: resolution has no integrity hash',
      "line 6: a resolution or tarball key not in pnpm's one-line form",
    ]);
  });

  it('fails quoted or escaped keys and block-style resolutions, which pnpm does not write', () => {
    const quoted = [
      '  pkg@1.0.0:',
      '    "resolution": {integrity: sha512-abc==, "tarball": https://evil.example.invalid/x.tgz}',
      "    'resolution': {integrity: sha512-abc==}",
      '    resolution: {integrity: sha512-abc==, "tar\\u0062all": https://registry.npmjs.org/x.tgz}',
      '    resolution:',
      '      tarball: https://registry.npmjs.org/x.tgz',
    ].join('\n');
    assert.deepEqual(checkPnpmLock(quoted), [
      'line 2: double quote or backslash, which pnpm does not write',
      "line 3: a resolution or tarball key not in pnpm's one-line form",
      'line 4: double quote or backslash, which pnpm does not write',
      "line 5: a resolution or tarball key not in pnpm's one-line form",
      "line 6: a resolution or tarball key not in pnpm's one-line form",
    ]);
  });

  it('fails a URL on another host anywhere but a deprecation message', () => {
    const text = [
      "  'pkg@https://evil.example.invalid/pkg.tgz':",
      '    resolution: {integrity: sha512-abc==}',
      '    deprecated: moved, see https://example.invalid/notes',
    ].join('\n');
    assert.deepEqual(checkPnpmLock(text), [
      'line 1: https://evil.example.invalid/pkg.tgz is not on an allowed host',
    ]);
  });
});

describe('checkNpmrc', () => {
  it('passes no registry or the npm registry, and fails another one or one it cannot read', () => {
    assert.deepEqual(checkNpmrc('save-exact=true\nregistry=https://registry.npmjs.org\n'), []);
    assert.deepEqual(checkNpmrc('@transcoda:registry=https://npm.example.invalid/'), [
      'line 1: @transcoda:registry=https://npm.example.invalid/ is not registry=https://registry.npmjs.org/',
    ]);
    assert.equal(checkNpmrc('"registry"=https://npm.example.invalid/').length, 1);
    assert.equal(checkNpmrc('registry = https://registry.npmjs.org/').length, 1);
  });
});

describe('checkWorkspace', () => {
  it('fails registries and pnpmfiles in pnpm-workspace.yaml', () => {
    assert.deepEqual(checkWorkspace("packages:\n  - 'plugins/*'\n"), []);
    assert.equal(
      checkWorkspace('registries:\n  default: https://npm.example.invalid/\npnpmfile: x.cjs\n')
        .length,
      2,
    );
  });
});
