// Starts a Seerr container with Jellyfin next to it and one request, and hands Seerr's address and
// its API key to the recorder.
//
// Seerr is set up the way its first-run page does it: the Jellyfin administrator signs in (the
// Jellyfin recorder, jellyfin.mjs, pinned like the services) and becomes Seerr's administrator,
// "recorder". Seerr looks every title up on TMDB; real TMDB answers would put real titles into the
// fixtures, so the recording answers Seerr from an invented catalogue instead
// (scripts/record/stubs/tmdb.mjs, run with the Seerr image's own Node as `api.themoviedb.org` on
// the recording's network, over HTTPS with a certificate made for the recording that Seerr
// trusts). The administrator then requests the movie "The Glass Orchard"; nothing else is
// requested. Seerr's update check (GitHub) is off.
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { baseUrl, docker, http, ids, imageRef, network, remove, run, waitFor } from '../docker.mjs';
import { CATALOGUE } from '../stubs/tmdb.mjs';
import { start as startJellyfin } from './jellyfin.mjs';

const PORT = 5055;
const TMDB_HOST = 'api.themoviedb.org';
const STUBS = fileURLToPath(new URL('../stubs/', import.meta.url));

/** The media server Seerr signs in to, pinned like the services: Jellyfin 12.4. */
const JELLYFIN = {
  image: 'jellyfin/jellyfin',
  pin: {
    tag: '12.4.20261026-211555',
    digest: 'sha256:fea863d0cd9ec445985d9c75fc6ed64e38a1d2766cf0c250a33d553f4fc1b771',
  },
};

/** The one title the administrator requests. */
export const REQUESTED = CATALOGUE.movies[0];

/** A certificate for the TMDB stand-in, valid for two days; Seerr trusts it as a CA. */
async function certificate(dir) {
  mkdirSync(dir, { recursive: true });
  await promisify(execFile)('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    `/CN=${TMDB_HOST}`,
    '-addext',
    `subjectAltName=DNS:${TMDB_HOST}`,
    '-keyout',
    join(dir, 'key.pem'),
    '-out',
    join(dir, 'cert.pem'),
  ]);
}

/** A JSON request with a session cookie; returns the answer and the cookie Seerr set. */
async function call(url, { method = 'GET', cookie, body } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie === undefined ? {} : { cookie }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${new URL(url).pathname} answered ${res.status}`);
  const set = res.headers.get('set-cookie');
  return { body: text === '' ? null : JSON.parse(text), cookie: set?.split(';')[0] };
}

/** Starts Seerr from `pin` in `workDir`; returns `{ url, apiKey, stop }`. */
export async function start({ image, pin, workDir, name }) {
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  const tmdbName = `${name}-tmdb`;
  const jellyfinName = `${name}-jellyfin`;
  // An interrupted recording can leave the containers behind, and a network with a container
  // still on it cannot be removed and created again.
  for (const c of [name, tmdbName, jellyfinName]) await remove(c);
  const net = await network(`${name}-net`);
  const stop = async () => {
    for (const c of [name, tmdbName, jellyfinName]) await remove(c);
    await net.remove();
  };
  try {
    const certs = join(workDir, 'certs');
    const config = join(workDir, 'config');
    mkdirSync(config, { recursive: true });
    await certificate(certs);
    const { uid, gid } = ids();
    const user = `${uid}:${gid}`;
    await run({
      name: tmdbName,
      image: ref,
      hostname: TMDB_HOST,
      network: net.name,
      user,
      volumes: { [STUBS]: '/stubs:ro', [certs]: '/certs:ro' },
      args: ['node', '/stubs/tmdb.mjs', '/certs/cert.pem', '/certs/key.pem'],
    });
    const jellyfin = await startJellyfin({
      ...JELLYFIN,
      workDir: join(workDir, 'jellyfin'),
      name: jellyfinName,
      network: net.name,
    });
    await run({
      name,
      image: ref,
      hostname: 'seerr',
      port: PORT,
      network: net.name,
      user,
      env: { NODE_EXTRA_CA_CERTS: '/certs/cert.pem', TZ: 'Etc/UTC' },
      volumes: { [config]: '/app/config', [certs]: '/certs:ro' },
    });
    const url = await baseUrl(name, PORT);
    await waitFor('Seerr to start', async () =>
      (await http(`${url}/api/v1/status`))?.version ? true : undefined,
    );
    const apiKey = await setUp(url, jellyfin);
    return { url, apiKey, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

async function setUp(url, jellyfin) {
  const { cookie } = await call(`${url}/api/v1/auth/jellyfin`, {
    method: 'POST',
    body: {
      username: jellyfin.user,
      password: jellyfin.password,
      hostname: 'jellyfin',
      port: 8096,
      useSsl: false,
      urlBase: '',
      email: 'recorder@example.invalid',
      serverType: 2, // Jellyfin
    },
  });
  if (cookie === undefined) throw new Error('Seerr set no session cookie');
  await call(`${url}/api/v1/settings/main`, {
    method: 'POST',
    cookie,
    body: { versionCheck: false },
  });
  await call(`${url}/api/v1/settings/initialize`, { method: 'POST', cookie });
  const { body: main } = await call(`${url}/api/v1/settings/main`, { cookie });
  const apiKey = main?.apiKey;
  if (typeof apiKey !== 'string' || apiKey === '') throw new Error('Seerr has no API key');
  const headers = { 'X-Api-Key': apiKey };
  await http(`${url}/api/v1/request`, {
    method: 'POST',
    headers,
    body: { mediaType: 'movie', mediaId: REQUESTED.id },
  });
  const movie = await http(`${url}/api/v1/movie/${REQUESTED.id}`, { headers });
  if (movie?.mediaInfo?.requests?.length !== 1) {
    throw new Error(`Seerr did not keep the request for ${REQUESTED.title}`);
  }
  return apiKey;
}
