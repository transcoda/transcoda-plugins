// Every package the lockfile resolves comes from the npm registry, or is the shared tooling
// (@transcoda/dev-config) from a pinned commit of transcoda/.github. Anything else (another
// registry, a tarball on some other host, a git or local-directory dependency) fails, so a
// pull request cannot swap in a package from elsewhere by editing the lockfile.
// - pnpm-lock.yaml: each `resolution: {...}` is integrity only (the registry), or a tarball on an
//   allowed URL. No git, directory or file: resolutions.
// - .npmrc: no `registry=` (or `@scope:registry=`) other than the npm registry, since an
//   integrity-only resolution is fetched from whatever registry is configured.
// It has no dependencies (node: modules only), so CI runs it before the installs as well as in
// `pnpm check`. Core runs the same check (its scripts/check-lockfile.ts).
// Exports the checks for tests; the CLI runs only when executed directly.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REGISTRY = 'https://registry.npmjs.org/';
const ALLOWED_URLS = [
  /^https:\/\/registry\.npmjs\.org\/[^\s]+$/,
  /^https:\/\/codeload\.github\.com\/transcoda\/\.github\/tar\.gz\/[0-9a-f]{40}$/,
];

export const allowedUrl = (url) => ALLOWED_URLS.some((re) => re.test(url));

/** Problems in a pnpm-lock.yaml's text, each prefixed with its line number. */
export function checkPnpmLock(text) {
  const problems = [];
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    const at = `line ${i + 1}`;
    const tarballs = [...line.matchAll(/\btarball:\s*([^\s,}]+)/g)].map((m) => m[1] ?? '');
    for (const url of tarballs) {
      if (!allowedUrl(url)) problems.push(`${at}: tarball ${url} is not on an allowed host`);
    }
    if (!/^\s*resolution:/.test(line)) continue;
    const body = /^\s*resolution:\s*\{(.*)\}\s*$/.exec(line)?.[1];
    if (body === undefined) {
      problems.push(`${at}: resolution is not a one-line {...} map`);
      continue;
    }
    const fields = new Map(
      body.split(',').map((part) => {
        const [key = '', ...rest] = part.split(':');
        return [key.trim(), rest.join(':').trim()];
      }),
    );
    for (const key of fields.keys()) {
      if (!['integrity', 'tarball', 'gitHosted'].includes(key)) {
        problems.push(`${at}: resolution field ${key} (${fields.get(key)}) is not allowed`);
      }
    }
    if (!fields.has('integrity')) problems.push(`${at}: resolution has no integrity hash`);
  }
  return problems;
}

/** Problems in an .npmrc's text: a registry other than the npm registry. */
export function checkNpmrc(text) {
  const problems = [];
  for (const [i, line] of text.split('\n').entries()) {
    const m = /^\s*((?:@[^:\s]+:)?registry)\s*=\s*(\S+)\s*$/.exec(line);
    if (m && m[2]?.replace(/\/?$/, '/') !== REGISTRY) {
      problems.push(`line ${i + 1}: ${m[1]} is ${m[2]}, not ${REGISTRY}`);
    }
  }
  return problems;
}

/** Every problem in the repository's lockfiles and .npmrc, prefixed with the file. */
export function checkLockfiles(root) {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const prefixed = (file, problems) => problems.map((p) => `${file} ${p}`);
  const problems = prefixed('pnpm-lock.yaml', checkPnpmLock(read('pnpm-lock.yaml')));
  if (existsSync(join(root, '.npmrc')))
    problems.push(...prefixed('.npmrc', checkNpmrc(read('.npmrc'))));
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(fileURLToPath(import.meta.url), '..', '..');
  const problems = checkLockfiles(root);
  if (problems.length > 0) {
    console.error('Lockfile sources outside the npm registry and transcoda/.github:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('check-lockfile: ok');
}
