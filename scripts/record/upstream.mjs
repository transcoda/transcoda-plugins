// Moves each version matrix (plugins/*/fixtures/versions.json) to the newest upstream builds,
// from the image tags on Docker Hub. For every line it tracks, a newer build on that line becomes
// its pin (a rebuild of the same version, such as a new linuxserver `-ls` tag, does not count).
// When a channel's pointer tag (`latest`, `develop`) is on a line the matrix does not track yet,
// that line is added; lines are never removed (docs/recording.md, "Adding and dropping a line").
//
//   node scripts/record/upstream.mjs [<plugin>...] [--write]   prints the changes; --write saves them
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { recordedPlugins } from './record.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

export const parseVersion = (v) => v.split('.').map((n) => Number.parseInt(n, 10));

export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** `4.0` for `4.0.20.3014`. */
export const lineOf = (version) => version.split('.').slice(0, 2).join('.');

const lineOrder = (a, b) => compareVersions(a.line, b.line);

/** `12.4` as the service reports it when it reports `parts` numbers: `12.4.0` for 3. */
export function padVersion(version, parts = 0) {
  const n = version.split('.');
  while (n.length < parts) n.push('0');
  return n.join('.');
}

/** Tags as builds of one channel: `{ version, tag, digest }`, newest first. */
export function buildsOf(spec, tags) {
  const re = new RegExp(spec.tag);
  return tags
    .flatMap((t) => {
      const m = re.exec(t.name);
      return m?.[1] && t.digest
        ? [{ version: padVersion(m[1], spec.parts), tag: t.name, digest: t.digest }]
        : [];
    })
    .sort(
      (a, b) =>
        compareVersions(b.version, a.version) ||
        b.tag.localeCompare(a.tag, 'en', { numeric: true }),
    );
}

/**
 * The service's lines after this month's upstream builds, and what changed. `tags` are the image's
 * tags as Docker Hub lists them (`{ name, digest }`). Channels are taken in the order the matrix
 * lists them, the most stable first: a line the pointer of an earlier channel reaches moves to that
 * channel (a develop line that went stable), never back.
 */
export function plan(service, tags) {
  const lines = service.lines.map((p) => ({ ...p }));
  const changes = [];
  const channels = Object.entries(service.channels);
  const rank = (name) => channels.findIndex(([n]) => n === name);
  for (const [name, spec] of channels) {
    const builds = buildsOf(spec, tags);
    const pointer = tags.find((t) => t.name === spec.pointer);
    const head = builds.find((b) => b.digest === pointer?.digest);
    if (head === undefined) {
      changes.push({ kind: 'skipped', channel: name, why: `no build matches ${spec.pointer}` });
      continue;
    }
    const newest = (line) =>
      builds.find(
        (b) => lineOf(b.version) === line && compareVersions(b.version, head.version) <= 0,
      );
    const headLine = lineOf(head.version);
    const tracked = lines.find((p) => p.line === headLine);
    if (tracked === undefined) {
      lines.push({
        line: headLine,
        channel: name,
        version: head.version,
        tag: head.tag,
        digest: head.digest,
      });
      changes.push({ kind: 'new', line: headLine, channel: name, to: head.version });
    } else if (tracked.channel !== name && rank(name) < rank(tracked.channel)) {
      changes.push({ kind: 'channel', line: headLine, from: tracked.channel, to: name });
      tracked.channel = name;
      tracked.version = '0';
    }
    for (const pin of lines.filter((p) => p.channel === name)) {
      const best = newest(pin.line);
      if (best !== undefined && compareVersions(best.version, pin.version) > 0) {
        if (pin.version !== '0') {
          changes.push({ kind: 'patch', line: pin.line, from: pin.version, to: best.version });
        }
        Object.assign(pin, { version: best.version, tag: best.tag, digest: best.digest });
      }
    }
  }
  return { lines: lines.sort(lineOrder), changes };
}

const hubRepo = (image) => (image.includes('/') ? image : `library/${image}`);

const HUB = 'https://hub.docker.com/v2/repositories/';
const RECENT_PAGES = 5;
// Docker Hub serves at most 10 pages of 100 to anonymous clients (page 11 answers 403).
const MAX_PAGES = 10;

async function hub(path) {
  const res = await fetch(`${HUB}${path}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Docker Hub answered ${res.status} for ${path}`);
  return res.json();
}

/** The tags `plan` needs: the pointers, the newest ones, and those of every tracked line. */
export async function tagsOf(service, get = hub) {
  const repo = hubRepo(service.image);
  const byName = new Map();
  const add = (t) => byName.set(t.name, { name: t.name, digest: t.digest });
  for (const spec of Object.values(service.channels))
    add(await get(`${repo}/tags/${spec.pointer}`));
  const lists = [`${repo}/tags?page_size=100&ordering=last_updated`];
  for (const pin of service.lines) {
    lists.push(
      `${repo}/tags?page_size=100&ordering=last_updated&name=${encodeURIComponent(`${pin.line}.`)}`,
    );
  }
  // The newest pages of each list: newest first, so the newest builds of every tracked line and
  // the pointers' builds are on them, even for an image with thousands of tags.
  for (const [i, list] of lists.entries()) {
    let next = list;
    for (let page = 0; next && page < (i === 0 ? RECENT_PAGES : MAX_PAGES); page++) {
      const body = await get(next.replace(HUB, ''));
      for (const t of body.results ?? []) add(t);
      next = typeof body.next === 'string' && body.next.startsWith(HUB) ? body.next : null;
    }
  }
  return [...byName.values()];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const only = args.filter((a) => !a.startsWith('--'));
  for (const p of only) {
    if (!recordedPlugins().includes(p))
      throw new Error(`plugins/${p} has no fixtures/versions.json`);
  }
  let changed = 0;
  for (const plugin of only.length > 0 ? only : recordedPlugins()) {
    const file = join(root, 'plugins', plugin, 'fixtures', 'versions.json');
    const matrix = JSON.parse(readFileSync(file, 'utf8'));
    for (const [name, service] of Object.entries(matrix.services)) {
      const { lines, changes } = plan(service, await tagsOf(service));
      for (const c of changes) {
        console.log(`${plugin}: ${name} ${JSON.stringify(c)}`);
        if (c.kind !== 'skipped') changed++;
      }
      service.lines = lines;
    }
    if (write) writeFileSync(file, `${JSON.stringify(matrix, null, 2)}\n`);
  }
  console.log(changed === 0 ? 'every line is on its newest build' : `${changed} change(s)`);
}
