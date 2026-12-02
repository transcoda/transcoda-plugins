// Fails when a recorded fixture holds something that looks like a secret or names the machine it
// was recorded on: a key or token, a high-entropy string, a private or public IP address, a home
// directory, or one of the exact values passed in (the recording's own API key, the host name).
// Normalizing should have replaced all of these with placeholders; this is the second net.
//   node scripts/record/secret-scan.mjs <dir or file>...    exit 1, one line per finding
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PATTERNS = [
  ['hex key', /\b[0-9a-f]{32,}\b/gi],
  ['guid', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi],
  ['JSON web token', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['authorization value', /\b(?:Bearer|Basic|MediaBrowser|Emby)\s+[A-Za-z0-9._~+/=-]{12,}/g],
  ['token prefix', /\b(?:ghp_|gho_|ghs_|github_pat_|xox[abpr]-|sk-|AKIA)[A-Za-z0-9_-]{12,}/g],
  ['MAC address', /\b(?:[0-9A-F]{2}[:-]){5}[0-9A-F]{2}\b/gi],
  ['home directory', /(?:\/Users|\/home)\/[^/\s"]+/g],
  ['IP address', /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g],
];

/** Addresses that are fine in a fixture: documentation ranges, loopback, any and broadcast. */
const OK_IP =
  /^(?:192\.0\.2|198\.51\.100|203\.0\.113)\.\d+$|^(?:0\.0\.0\.0|127\.0\.0\.1|255\.255\.255\.255)$/;

/** All zeros and the like: the placeholders normalizing writes. */
const lowEntropy = (s) => new Set(s.replace(/-/g, '').toLowerCase()).size <= 2;
/** The numbered hex placeholders normalizing writes: a zero-padded counter (`…0012`). */
const counter = (s) => /^0{20,}[1-9]\d*$/.test(s.replace(/-/g, ''));

/** A long run of letters and digits mixing cases and digits, as random tokens do. */
function tokenLike(s) {
  for (const m of s.matchAll(/[A-Za-z0-9+/_=-]{32,}/g)) {
    const t = m[0];
    if (/[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t) && !/^[A-Za-z]+[-_]/.test(t)) return t;
  }
  return null;
}

/** Every finding in one text, `literals` being exact values that must not appear. */
export function scanText(text, literals = []) {
  const found = [];
  for (const lit of literals) {
    if (!lit || lit.length < 3) continue;
    // A long value anywhere; a short one (a host name such as `nas`) only as a whole word, so it
    // does not match inside unrelated words.
    const hit =
      lit.length >= 6
        ? text.includes(lit)
        : new RegExp(
            `(?<![A-Za-z0-9_])${lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`,
          ).test(text);
    if (hit) found.push({ what: 'recorded secret', value: lit });
  }
  for (const [what, re] of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const value = m[0];
      if ((what === 'hex key' || what === 'guid') && (lowEntropy(value) || counter(value)))
        continue;
      if (what === 'IP address') {
        if (value.split('.').some((o) => Number(o) > 255) || OK_IP.test(value)) continue;
      }
      found.push({ what, value });
    }
  }
  const token = tokenLike(text);
  if (token !== null) found.push({ what: 'token-like string', value: token });
  return found;
}

function* files(path) {
  if (statSync(path).isDirectory()) {
    for (const name of readdirSync(path).sort()) yield* files(join(path, name));
  } else if (path.endsWith('.json')) yield path;
}

/** Findings in every .json file under `paths`, as `file: what (value)` lines. */
export function scanPaths(paths, literals = []) {
  const out = [];
  for (const p of paths) {
    for (const file of files(p)) {
      if (file.endsWith('versions.json')) continue; // image digests, not recordings
      for (const f of scanText(readFileSync(file, 'utf8'), literals)) {
        out.push(`${file}: ${f.what} (${f.value.slice(0, 4)}…)`);
      }
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const paths = process.argv.slice(2);
  if (paths.length === 0) {
    console.error('usage: secret-scan.mjs <dir or file>...');
    process.exit(2);
  }
  const findings = scanPaths(paths, (process.env.SECRET_SCAN_LITERALS ?? '').split('\n'));
  for (const f of findings) console.error(f);
  if (findings.length > 0) {
    console.error(`${findings.length} value(s) that look like secrets or machine details`);
    process.exit(1);
  }
  console.log('no secrets found');
}
