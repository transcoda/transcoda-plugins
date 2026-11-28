import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { allowedUrl, checkLockfiles, checkNpmrc, checkPnpmLock } from './check-lockfile.mjs';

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
      'line 4: tarball https://evil.example.invalid/pkg-1.0.0.tgz is not on an allowed host',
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

  it('fails a resolution without an integrity hash, or one it cannot read', () => {
    const text = lock('{tarball: https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz}', '');
    assert.deepEqual(checkPnpmLock(text), [
      'line 4: resolution has no integrity hash',
      'line 6: resolution is not a one-line {...} map',
    ]);
  });
});

describe('checkNpmrc', () => {
  it('passes no registry or the npm registry, and fails another one', () => {
    assert.deepEqual(checkNpmrc('save-exact=true\nregistry=https://registry.npmjs.org\n'), []);
    assert.deepEqual(checkNpmrc('@transcoda:registry=https://npm.example.invalid/'), [
      'line 1: @transcoda:registry is https://npm.example.invalid/, not https://registry.npmjs.org/',
    ]);
  });
});
