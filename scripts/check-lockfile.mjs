// Every package the lockfile resolves comes from the npm registry, or is the shared tooling
// (@transcoda/dev-config) from a pinned commit of transcoda/.github. Anything else (another
// registry, a tarball on some other host, a git or local-directory dependency) fails, so a
// pull request cannot swap in a package from elsewhere by editing the lockfile.
// - pnpm-lock.yaml: each `resolution: {...}` is integrity only (the registry), or a git-hosted
//   tarball (`gitHosted: true`) on an allowed URL. No git, directory or file: resolutions, no
//   tarball on a registry package, and every URL in the file is allowed.
//   The check reads the lines as pnpm writes them and fails on what it cannot read that way:
//   double quotes or backslashes (quoted or escaped keys), a `resolution` or `tarball` key in
//   any other form.
// - .npmrc and pnpm-workspace.yaml: no registry other than the npm registry (an integrity-only
//   resolution is fetched from whatever registry is configured), and no pnpmfile (it could
//   rewrite what gets installed).
// It has no dependencies, so CI runs it before `pnpm install` as well as in `pnpm check`.
// `node scripts/check-lockfile.mjs [root]` checks another checkout (the release workflow
// checks an older tag with this copy). Core has the same check (scripts/check-lockfile.ts).
// Exports the checks for tests; the CLI runs only when executed directly.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REGISTRY = 'https://registry.npmjs.org/';
const ALLOWED_URLS = [
  /^https:\/\/registry\.npmjs\.org\/[^\s]+$/,
  /^https:\/\/codeload\.github\.com\/transcoda\/\.github\/tar\.gz\/[0-9a-f]{40}$/,
];
const RESOLUTION_FIELDS = ['integrity', 'tarball', 'gitHosted'];

export const allowedUrl = (url) => ALLOWED_URLS.some((re) => re.test(url));

/** Problems in a pnpm-lock.yaml's text, each prefixed with its line number. */
export function checkPnpmLock(text) {
  const problems = [];
  for (const [i, line] of text.split('\n').entries()) {
    const at = `line ${i + 1}`;
    if (/["\\]/.test(line)) {
      problems.push(`${at}: double quote or backslash, which pnpm does not write`);
      continue;
    }
    // A deprecation message is text pnpm shows, not a source; any other URL must be allowed.
    if (!/^\s*deprecated:/.test(line)) {
      for (const [url] of line.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s,}']+/gi)) {
        if (!allowedUrl(url)) problems.push(`${at}: ${url} is not on an allowed host`);
      }
    }
    const resolution = /^\s*resolution: \{([^{}]*)\}$/.exec(line);
    if (!resolution) {
      if (/(resolution|tarball)'?\s*:/.test(line)) {
        problems.push(`${at}: a resolution or tarball key not in pnpm's one-line form`);
      }
      continue;
    }
    const fields = new Map(
      (resolution[1] ?? '').split(', ').map((part) => {
        const [key = '', ...rest] = part.split(': ');
        return [key, rest.join(': ')];
      }),
    );
    for (const [key, value] of fields) {
      if (!RESOLUTION_FIELDS.includes(key))
        problems.push(`${at}: resolution field ${key} (${value}) is not allowed`);
    }
    const tarball = fields.get('tarball');
    if (tarball !== undefined && !allowedUrl(tarball)) {
      problems.push(`${at}: tarball ${tarball} is not on an allowed host`);
    }
    // pnpm writes a tarball only for a git-hosted package; a registry package is fetched by name,
    // version and integrity, so a tarball there would swap in another file.
    if (tarball !== undefined && fields.get('gitHosted') !== 'true') {
      problems.push(`${at}: tarball on a package that is not git-hosted`);
    }
    if (!fields.has('integrity')) problems.push(`${at}: resolution has no integrity hash`);
  }
  return problems;
}

/** Problems in an .npmrc's text: any registry setting but the npm registry itself. */
export function checkNpmrc(text) {
  const problems = [];
  for (const [i, line] of text.split('\n').entries()) {
    if (!/registry/i.test(line)) continue;
    const m = /^((?:@[a-z0-9][a-z0-9._-]*:)?registry)=(\S+)$/.exec(line.trim());
    if (!m || m[2]?.replace(/\/?$/, '/') !== REGISTRY) {
      problems.push(`line ${i + 1}: ${line.trim()} is not registry=${REGISTRY}`);
    }
  }
  return problems;
}

/** Problems in a pnpm-workspace.yaml's text: registries and pnpmfiles are set nowhere. */
export function checkWorkspace(text) {
  return text
    .split('\n')
    .flatMap((line, i) =>
      /registr|pnpmfile/i.test(line)
        ? [`line ${i + 1}: ${line.trim()} (registries and pnpmfiles are not allowed)`]
        : [],
    );
}

/** Every problem in the repository's lockfiles and package-manager settings, prefixed with the file. */
export function checkLockfiles(root) {
  const read = (file) => readFileSync(join(root, file), 'utf8');
  const prefixed = (file, problems) => problems.map((p) => `${file} ${p}`);
  const problems = [
    ...prefixed('pnpm-lock.yaml', checkPnpmLock(read('pnpm-lock.yaml'))),
    ...prefixed('pnpm-workspace.yaml', checkWorkspace(read('pnpm-workspace.yaml'))),
  ];
  if (existsSync(join(root, '.npmrc')))
    problems.push(...prefixed('.npmrc', checkNpmrc(read('.npmrc'))));
  for (const file of ['.pnpmfile.cjs', '.pnpmfile.mjs']) {
    if (existsSync(join(root, file)))
      problems.push(`${file}: a pnpmfile can rewrite what gets installed`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2]
    ? resolve(process.argv[2])
    : join(fileURLToPath(import.meta.url), '..', '..');
  const problems = checkLockfiles(root);
  if (problems.length > 0) {
    console.error('Lockfile sources outside the npm registry and transcoda/.github:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('check-lockfile: ok');
}
