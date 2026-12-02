// Starts a Jellyfin container with a small seeded library and hands its address and an API key it
// generated to the recorder.
//
// The library: a "Shows" library at /media/shows with one episode of the invented "The Larchwood
// Files", and a "Movies" library at /media/movies with the invented "The Glass Orchard (2021)".
// The files are two-second test videos made with the image's own ffmpeg. Internet metadata and
// image fetchers are off, so nothing about a real title can end up in a fixture.
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { baseUrl, docker, http, ids, imageRef, remove, run, waitFor } from '../docker.mjs';

const PORT = 8096;
/** The administrator the first-run wizard creates. */
const USER = 'recorder';
const FFMPEG = '/usr/lib/jellyfin-ffmpeg/ffmpeg';

export const LIBRARY = {
  libraries: [
    { name: 'Shows', type: 'tvshows', path: '/media/shows' },
    { name: 'Movies', type: 'movies', path: '/media/movies' },
  ],
  files: [
    '/media/shows/The Larchwood Files/Season 01/The Larchwood Files - S01E01.mkv',
    '/media/movies/The Glass Orchard (2021)/The Glass Orchard (2021).mkv',
  ],
};

const CLIENT =
  'MediaBrowser Client="transcoda-recorder", Device="recorder", DeviceId="transcoda-recorder", Version="1.0.0"';

const NO_INTERNET = ['Series', 'Season', 'Episode', 'Movie'].map((Type) => ({
  Type,
  MetadataFetchers: [],
  ImageFetchers: [],
}));

/**
 * Starts Jellyfin from `pin` in `workDir`; returns `{ url, apiKey, stop, user, password }` (the
 * administrator, for a service that signs in to Jellyfin). `network`, when set, is a network from
 * `network()` in docker.mjs, where another recording's service reaches it by its hostname.
 */
export async function start({ image, pin, workDir, name, network }) {
  const config = join(workDir, 'config');
  const cache = join(workDir, 'cache');
  const media = join(workDir, 'media');
  mkdirSync(config, { recursive: true });
  mkdirSync(cache, { recursive: true });
  for (const f of LIBRARY.files) {
    mkdirSync(join(media, f.slice('/media/'.length, f.lastIndexOf('/'))), { recursive: true });
  }
  const { uid, gid } = ids();
  const user = `${uid}:${gid}`;
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  for (const f of LIBRARY.files) {
    await docker(
      'run',
      '--rm',
      '--user',
      user,
      '--entrypoint',
      FFMPEG,
      '-v',
      `${media}:/media`,
      ref,
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=160x90:rate=10:duration=2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      f,
    );
  }
  await run({
    name,
    image: ref,
    hostname: 'jellyfin',
    network,
    port: PORT,
    user,
    volumes: { [config]: '/config', [cache]: '/cache', [media]: '/media' },
  });
  try {
    const password = randomBytes(12).toString('hex');
    const apiKey = await setUp(await baseUrl(name, PORT), password);
    return {
      url: await baseUrl(name, PORT),
      apiKey,
      stop: () => remove(name),
      // For a service that signs in to Jellyfin itself (seerr.mjs).
      user: USER,
      password,
    };
  } catch (e) {
    await remove(name);
    throw e;
  }
}

async function setUp(url, password) {
  // Until the first-run wizard is done, Jellyfin 12 answers with a small startup server (other
  // JSON casing, a 503 for most paths); wait for the wizard's own endpoint.
  const client = { Authorization: CLIENT };
  await waitFor('Jellyfin to start', async () =>
    (await http(`${url}/Startup/Configuration`, { headers: client })) ? true : undefined,
  );
  await http(`${url}/Startup/Configuration`, {
    method: 'POST',
    headers: client,
    body: { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' },
  });
  await http(`${url}/Startup/User`, { headers: client });
  await http(`${url}/Startup/User`, {
    method: 'POST',
    headers: client,
    body: { Name: USER, Password: password },
  });
  await http(`${url}/Startup/RemoteAccess`, {
    method: 'POST',
    headers: client,
    body: { EnableRemoteAccess: false, EnableAutomaticPortMapping: false },
  }).catch(() => {}); // not every version has this step
  await http(`${url}/Startup/Complete`, { method: 'POST', headers: client });
  const session = await waitFor('Jellyfin to accept the new user', () =>
    http(`${url}/Users/AuthenticateByName`, {
      method: 'POST',
      headers: client,
      body: { Username: USER, Pw: password },
    }),
  );
  const auth = { Authorization: `${CLIENT}, Token="${session.AccessToken}"` };
  await http(`${url}/Auth/Keys?app=transcoda-recorder`, { method: 'POST', headers: auth });
  const keys = await http(`${url}/Auth/Keys`, { headers: auth });
  const apiKey = keys.Items?.find((k) => k.AppName === 'transcoda-recorder')?.AccessToken;
  if (!apiKey) throw new Error('Jellyfin created no API key');

  for (const lib of LIBRARY.libraries) {
    const q = new URLSearchParams({
      name: lib.name,
      collectionType: lib.type,
      refreshLibrary: 'false',
    });
    await http(`${url}/Library/VirtualFolders?${q}`, {
      method: 'POST',
      headers: auth,
      body: {
        LibraryOptions: {
          PathInfos: [{ Path: lib.path }],
          TypeOptions: NO_INTERNET,
          EnableRealtimeMonitor: false,
          EnableTrickplayImageExtraction: false,
          ExtractTrickplayImagesDuringLibraryScan: false,
          EnableChapterImageExtraction: false,
          ExtractChapterImagesDuringLibraryScan: false,
          SaveLocalMetadata: false,
        },
      },
    });
  }
  await http(`${url}/Library/Refresh`, { method: 'POST', headers: auth });
  await waitFor(
    'Jellyfin to scan the library',
    async () => {
      const q = new URLSearchParams({ Recursive: 'true', Fields: 'Path', IsFolder: 'false' });
      const items = await http(`${url}/Items?${q}`, { headers: auth });
      const paths = new Set((items.Items ?? []).map((i) => i.Path));
      return LIBRARY.files.every((f) => paths.has(f)) ? true : undefined;
    },
    { everyMs: 2000 },
  );
  // Let the scan's follow-up work (media info, the library's own refresh) settle.
  await waitFor(
    'Jellyfin to finish its library tasks',
    async () => {
      const tasks = await http(`${url}/ScheduledTasks?IsHidden=false`, { headers: auth });
      return tasks.every((t) => t.State === 'Idle') ? true : undefined;
    },
    { everyMs: 2000 },
  );
  return apiKey;
}
