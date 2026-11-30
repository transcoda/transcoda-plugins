// Builds the catalog index (what core's catalogIndexSchema accepts) from the GitHub releases.
//   node scripts/build-catalog.mjs --out index.json            (gh api repos/$GITHUB_REPOSITORY/releases)
//   node scripts/build-catalog.mjs --from releases.json --out index.json   (a saved API response)
// buildCatalog() is pure: it takes normalised releases and never touches the network.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HEADINGS, TYPES } from '@transcoda/dev-config/changes';
import semver from 'semver';

const SHA256 = /^[0-9a-f]{64}$/;

/** At most this many notes per version; the rest are dropped (breaking ones come first). */
export const MAX_NOTES = 20;
/** A note's text is cut to this many characters, ending in an ellipsis. */
export const MAX_NOTE_TEXT = 500;

const TYPE_OF_HEADING = new Map(TYPES.map((type) => [HEADINGS[type], type]));

/**
 * A note's text without inline Markdown: link text instead of the link, code spans and
 * bold without their markers, backslash escapes undone, whitespace collapsed. Single `*` or `_`
 * are left as they are. Cut to MAX_NOTE_TEXT.
 */
export function plainText(text) {
  // Code spans first, kept aside (behind a private-use marker, removed from the input) so their
  // content stays literal (`__init__`, `\*`).
  const spans = [];
  const plain = text
    .replace(/\uE000/g, '')
    .replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _ticks, code) => {
      spans.push(code.trim());
      return `\uE000${spans.length - 1}\uE000`;
    })
    // A link destination may hold balanced parentheses (one level).
    .replace(/!?\[([^\]]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|])/g, '$1')
    .replace(/\uE000(\d+)\uE000/g, (_, i) => spans[Number(i)])
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= MAX_NOTE_TEXT) return plain;
  // Never end on half a surrogate pair: core counts UTF-16 code units, as this does.
  const cut = plain.slice(0, MAX_NOTE_TEXT - 1).replace(/[\uD800-\uDBFF]$/, '');
  return `${cut.trimEnd()}\u2026`;
}

/**
 * The release notes in a release body, as scripts/release-notes.mjs renders them (renderGroups
 * from @transcoda/dev-config/changes): a `### Breaking|New|Improved|Fixed` heading, then one
 * `- ` bullet per note. A line under a bullet that is not a bullet itself continues it (a body
 * edited by hand); any other heading ends the section. [] for a body without notes.
 */
export function parseNotes(body) {
  const notes = [];
  let type = null;
  let current = null;
  for (const line of (body ?? '').split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      type = TYPE_OF_HEADING.get(heading[1]) ?? null;
      current = null;
      continue;
    }
    if (type === null) continue;
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      current = { type, text: bullet[1] };
      notes.push(current);
    } else if (line.trim() === '') {
      current = null;
    } else if (current !== null) {
      current.text += ` ${line.trim()}`;
    }
  }
  // Heading order (breaking first) before the cap, so a hand-edited body never loses a breaking
  // note to it; the sort is stable, so bullets keep their order within a type.
  return notes
    .map((n) => ({ type: n.type, text: plainText(n.text) }))
    .filter((n) => n.text !== '')
    .sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type))
    .slice(0, MAX_NOTES);
}

function parseBody(body) {
  const core = /Built against core `([^`\s]+)`/.exec(body ?? '')?.[1];
  const attestation = /^Attestation: (\S+)[ \t]*$/m.exec(body ?? '')?.[1];
  return { coreTested: core ? [core] : [], attestation: attestation ?? null };
}

/**
 * Release = { tag, publishedAt, prerelease, body, assets: [{ name, url, size }],
 *             manifest: { name, version, sdk, sha256, size, ... },
 *             checksum: <text of the .js.sha256 asset> }
 */
export function buildCatalog(releases, packages, now) {
  const byPlugin = new Map();
  for (const release of releases) {
    const { name, version } = release.manifest;
    const label = `${name} ${version}`;
    const file = `${name}-${version}`;
    const asset = (suffix) => release.assets.find((a) => a.name === `${file}${suffix}`);
    const bundle = asset('.js');
    const manifestAsset = asset('.manifest.json');
    if (!bundle) throw new Error(`${label}: no bundle asset`);
    if (!manifestAsset) throw new Error(`${label}: no manifest asset`);
    const signature = asset('.js.sig');
    if (!signature) throw new Error(`${label}: no signature asset`);
    if (!asset('.js.sha256')) throw new Error(`${label}: no checksum asset`);
    const checksum = /^([0-9a-f]{64})\b/.exec(release.checksum ?? '')?.[1];
    if (!checksum || !SHA256.test(release.manifest.sha256)) {
      throw new Error(`${label}: unreadable sha256`);
    }
    if (checksum !== release.manifest.sha256) {
      throw new Error(`${label}: sha256 mismatch between the manifest and the .sha256 asset`);
    }
    const { network } = release.manifest;
    if (network !== undefined && !Array.isArray(network)) {
      throw new Error(`${label}: manifest network must be a list`);
    }
    const { discovery } = release.manifest;
    if (
      discovery !== undefined &&
      (discovery === null || typeof discovery !== 'object' || Array.isArray(discovery))
    ) {
      throw new Error(`${label}: manifest discovery must be an object`);
    }
    const { coreTested, attestation } = parseBody(release.body);
    const notes = parseNotes(release.body);
    const entry = {
      version,
      sdk: release.manifest.sdk,
      coreTested,
      url: bundle.url,
      manifestUrl: manifestAsset.url,
      signature: signature.url,
      sha256: release.manifest.sha256,
      size: release.manifest.size,
      attestation,
      releasedAt: new Date(release.publishedAt).toISOString(),
      // Where the build may send requests (SDK 1.3.0 manifests); core checks it against the
      // manifest at install. Manifests built before that have none, and neither does the entry.
      ...(network !== undefined ? { network } : {}),
      // How core finds the service on the network (SDK 1.7.0 manifests); core compares it with
      // the manifest at install, so the entry carries it exactly when the manifest does.
      ...(discovery !== undefined ? { discovery } : {}),
      // The release notes from the release body, for core's "What's new". A release without
      // notes has none; older cores ignore the field, as they did network and discovery.
      ...(notes.length > 0 ? { notes } : {}),
    };
    const prerelease = release.prerelease || semver.prerelease(version) !== null;
    const list = byPlugin.get(name) ?? [];
    list.push({ entry, prerelease });
    byPlugin.set(name, list);
  }
  const plugins = [];
  for (const name of [...byPlugin.keys()].sort()) {
    const meta = packages.get(name);
    if (!meta) throw new Error(`${name}: no plugins/${name}/package.json`);
    const list = byPlugin
      .get(name)
      .sort((a, b) => semver.rcompare(a.entry.version, b.entry.version));
    const stable = list.find((v) => !v.prerelease);
    if (!stable) continue;
    plugins.push({
      name,
      title: meta.title,
      description: meta.description,
      latest: stable.entry.version,
      versions: list.map((v) => v.entry),
    });
  }
  return { schema: 1, generated: now.toISOString(), plugins };
}

export function readPackages(root) {
  const packages = new Map();
  const dir = join(root, 'plugins');
  if (!existsSync(dir)) return packages;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name, 'package.json');
    if (!existsSync(path)) continue;
    const pkg = JSON.parse(readFileSync(path, 'utf8'));
    packages.set(name, { title: pkg.transcoda?.title ?? '', description: pkg.description ?? '' });
  }
  return packages;
}

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
  return res.text();
}

async function normalise(raw, fromDump) {
  const assets = raw.assets.map((a) => ({
    name: a.name,
    url: a.browser_download_url,
    size: a.size,
  }));
  const manifestAsset = assets.find((a) => a.name.endsWith('.manifest.json'));
  const checksumAsset = assets.find((a) => a.name.endsWith('.js.sha256'));
  if (!manifestAsset) throw new Error(`${raw.tag_name}: no manifest asset`);
  if (!checksumAsset) throw new Error(`${raw.tag_name}: no checksum asset`);
  return {
    tag: raw.tag_name,
    publishedAt: raw.published_at,
    prerelease: raw.prerelease,
    body: raw.body ?? '',
    assets,
    // Inline manifest/checksum are honoured only for a saved dump (--from, test input);
    // a live GitHub response is never trusted to carry them.
    manifest: (fromDump && raw.manifest) || JSON.parse(await download(manifestAsset.url)),
    checksum: (fromDump && raw.checksum) || (await download(checksumAsset.url)),
  };
}

function flatten(dump) {
  // `gh api --paginate --slurp` gives an array of pages; a plain dump is an array of releases.
  return dump.flatMap((item) => (Array.isArray(item) ? item : [item]));
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument '${a}'`);
    const value = argv[++i];
    if (value === undefined) throw new Error(`${a} needs a value`);
    flags[a.slice(2)] = value;
  }
  return flags;
}

async function main(argv) {
  const flags = parseArgs(argv);
  if (!flags.out) throw new Error('usage: build-catalog.mjs --out <file> [--from <releases.json>]');
  const root = fileURLToPath(new URL('..', import.meta.url));
  let dump;
  if (flags.from) dump = JSON.parse(readFileSync(flags.from, 'utf8'));
  else {
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error('GITHUB_REPOSITORY is not set (or pass --from)');
    dump = JSON.parse(
      execFileSync('gh', ['api', `repos/${repo}/releases`, '--paginate', '--slurp'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  }
  const releases = [];
  for (const raw of flatten(dump)) {
    if (raw.draft) continue;
    releases.push(await normalise(raw, Boolean(flags.from)));
  }
  const index = buildCatalog(releases, readPackages(root), new Date());
  writeFileSync(flags.out, `${JSON.stringify(index, null, 2)}\n`);
  console.log(`${flags.out}: ${index.plugins.length} plugins`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`build-catalog: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}
