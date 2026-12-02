// Records a plugin's cases against real services, one container per line of its version matrix
// (plugins/<plugin>/fixtures/versions.json), and saves the answers as fixtures in
// plugins/<plugin>/fixtures/<service>/<line>/. How to use it: docs/recording.md.
//
//   node scripts/record/record.mjs <plugin>... [--line <line>]   (pnpm record <plugin>)
//   node scripts/record/record.mjs --all
//
// For each line it starts the pinned image with a seeded library (scripts/record/services/), runs
// the plugin's recorded tests (src/recorded.test.ts, src/*.recorded.test.ts) against it, removes
// the container, and scans what was written for secrets. Then it formats the fixtures and replays
// them once. Exit 0: recorded and replayed; 1: a secret was found or a service would not start;
// 2: recorded, but a case failed against the real service or on replay.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { remove } from './docker.mjs';
import { scanPaths } from './secret-scan.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const SERVICE = /^[a-z][a-z0-9-]*$/;

export function parseArgs(argv) {
  const out = { plugins: [], line: null, all: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all') out.all = true;
    else if (a === '--line') {
      out.line = argv[++i] ?? null;
      if (out.line === null) throw new Error('--line needs a value, e.g. --line 4.0');
    } else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else out.plugins.push(a);
  }
  if (out.all === out.plugins.length > 0) {
    throw new Error('usage: record.mjs <plugin>... [--line <line>] | --all');
  }
  return out;
}

/** Plugins that have a version matrix. */
export function recordedPlugins(base = root) {
  const dir = join(base, 'plugins');
  return readdirSync(dir)
    .filter((p) => existsSync(join(dir, p, 'fixtures', 'versions.json')))
    .sort();
}

/** The plugin's recorded test files, relative to the repository root. */
export function recordedTestFiles(plugin, base = root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, name.name);
      if (name.isDirectory()) walk(path);
      else if (/(^|\.)recorded\.test\.ts$/.test(name.name)) out.push(relative(base, path));
    }
  };
  walk(join(base, 'plugins', plugin, 'src'));
  return out.sort();
}

function vitest(files, env) {
  const res = spawnSync('pnpm', ['exec', 'vitest', 'run', ...files], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: 'inherit',
  });
  return res.status === 0;
}

async function recordLine(plugin, service, spec, pin, files) {
  if (!SERVICE.test(service)) throw new Error(`bad service name ${service}`);
  const driverPath = join(root, 'scripts', 'record', 'services', `${service}.mjs`);
  if (!existsSync(driverPath)) {
    throw new Error(`no recorder for ${service}: add scripts/record/services/${service}.mjs`);
  }
  const driver = await import(pathToFileURL(driverPath).href);
  const lineDir = join(root, 'plugins', plugin, 'fixtures', service, pin.line);
  const workDir = mkdtempSync(join(process.env.RECORD_WORKDIR ?? tmpdir(), 'transcoda-record-'));
  const name = `transcoda-record-${plugin}-${service}-${pin.line.replace(/[^0-9a-z]/gi, '-')}`;
  console.log(`\n== ${plugin}: ${service} ${pin.line} (${pin.version}, ${spec.image}:${pin.tag})`);
  let started;
  let passed;
  try {
    started = await driver.start({ image: spec.image, pin, workDir, name });
    // Only now: a service that does not start leaves the line's recordings as they were.
    rmSync(lineDir, { recursive: true, force: true });
    passed = vitest(files, {
      TRANSCODA_RECORD_SERVICE: service,
      TRANSCODA_RECORD_LINE: pin.line,
      TRANSCODA_RECORD_URL: started.url,
      TRANSCODA_RECORD_API_KEY: started.apiKey,
    });
  } finally {
    if (started) await started.stop();
    else await remove(name);
    rmSync(workDir, { recursive: true, force: true });
  }
  const findings = existsSync(lineDir) ? scanPaths([lineDir], [started.apiKey, hostname()]) : [];
  return { passed, findings };
}

export async function record({ plugins, line }) {
  let secrets = 0;
  const failed = [];
  for (const plugin of plugins) {
    const fixtures = join(root, 'plugins', plugin, 'fixtures');
    const matrixFile = join(fixtures, 'versions.json');
    if (!existsSync(matrixFile)) throw new Error(`plugins/${plugin} has no fixtures/versions.json`);
    const files = recordedTestFiles(plugin);
    if (files.length === 0) throw new Error(`plugins/${plugin} has no src/recorded.test.ts`);
    const { services } = JSON.parse(readFileSync(matrixFile, 'utf8'));
    let any = false;
    for (const [service, spec] of Object.entries(services)) {
      for (const pin of spec.lines.filter((p) => line === null || p.line === line)) {
        any = true;
        const r = await recordLine(plugin, service, spec, pin, files);
        if (!r.passed) failed.push(`${plugin}: ${service} ${pin.line} (recording)`);
        for (const f of r.findings) console.error(f);
        secrets += r.findings.length;
      }
    }
    if (!any) throw new Error(`plugins/${plugin}: no line ${line} in fixtures/versions.json`);
    spawnSync('pnpm', ['exec', 'biome', 'format', '--write', relative(root, fixtures)], {
      cwd: root,
      stdio: 'inherit',
    });
    if (!vitest(files, {})) failed.push(`${plugin} (replay)`);
  }
  return { secrets, failed };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const plugins = args.all ? recordedPlugins() : args.plugins;
  const { secrets, failed } = await record({ plugins, line: args.line });
  if (secrets > 0) {
    console.error(`\nsecret scan: ${secrets} finding(s); fix the normalize rules and record again`);
    process.exit(1);
  }
  if (failed.length > 0) {
    console.error(`\nrecorded, but these failed:\n  ${failed.join('\n  ')}`);
    process.exit(2);
  }
  console.log('\nrecorded and replayed');
}
