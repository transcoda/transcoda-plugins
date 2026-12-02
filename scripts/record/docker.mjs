// Small Docker and HTTP helpers for the service recorders (scripts/record/services/*.mjs).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Runs `docker ...args` and returns its stdout. */
export async function docker(...args) {
  const { stdout } = await exec('docker', args, { maxBuffer: 16 * 1024 * 1024 });
  return stdout.trim();
}

/** The image reference with its pinned digest: Docker pulls by the digest, the tag is a label. */
export const imageRef = (image, pin) => `${image}:${pin.tag}@${pin.digest}`;

/** The uid and gid the container should write the bind mounts as, so the host can clean up. */
export function ids() {
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  return { uid, gid };
}

/**
 * Starts a container that publishes `port` on a free loopback port (none when `port` is unset).
 * `volumes` maps host paths to container paths; the container's hostname is fixed, so it never
 * names the recording machine. `user` (`uid:gid`) runs an image that has no PUID setting as the
 * recording user; `network` joins a network from `network()`, where other containers reach this
 * one by its hostname. `args` go after the image (its command).
 */
export async function run({
  name,
  image,
  hostname,
  port,
  env = {},
  volumes = {},
  user,
  network: net,
  args: command = [],
}) {
  await docker('rm', '-f', name).catch(() => {});
  const args = ['run', '-d', '--name', name, '--hostname', hostname];
  if (port !== undefined) args.push('-p', `127.0.0.1::${port}`);
  if (user !== undefined) args.push('--user', user);
  if (net !== undefined) args.push('--network', net, '--network-alias', hostname);
  for (const [k, v] of Object.entries(env)) args.push('-e', `${k}=${v}`);
  for (const [host, inside] of Object.entries(volumes)) args.push('-v', `${host}:${inside}`);
  args.push(image, ...command);
  await docker(...args);
}

/** Creates a network for a recording's containers; returns its name and a `remove` for it. */
export async function network(name) {
  await docker('network', 'rm', name).catch(() => {});
  await docker('network', 'create', name);
  return { name, remove: () => docker('network', 'rm', name).catch(() => {}) };
}

/** `http://127.0.0.1:<host port>` for the container's `port` (it changes on every start). */
export async function baseUrl(name, port) {
  const out = await docker('port', name, String(port));
  const hostPort = out.split('\n')[0]?.split(':').pop();
  if (!hostPort) throw new Error(`${name} publishes no port ${port}`);
  return `http://127.0.0.1:${hostPort}`;
}

export async function remove(name) {
  await docker('rm', '-f', name).catch(() => {});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls `check` until it returns a value other than undefined, or fails after `timeoutMs`. */
export async function waitFor(what, check, { timeoutMs = 180_000, everyMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    try {
      const v = await check();
      if (v !== undefined) return v;
    } catch (e) {
      last = e;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
    }
    await sleep(everyMs);
  }
}

/** fetch with a JSON body and a JSON (or empty) answer; throws on a status of 400 or more. */
export async function http(url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (res.status >= 400)
    throw new Error(`${method} ${new URL(url).pathname} answered ${res.status}`);
  return text === '' ? null : JSON.parse(text);
}
