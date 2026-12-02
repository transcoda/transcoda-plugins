// Starts an Emby container with a small seeded library and hands its address and an API key it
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
  'Emby Client="transcoda-recorder", Device="recorder", DeviceId="transcoda-recorder", Version="1.0.0"';

const NO_INTERNET = ['Series', 'Season', 'Episode', 'Movie'].map((Type) => ({
  Type,
  MetadataFetchers: [],
  ImageFetchers: [],
}));

/** Starts Emby from `pin` in `workDir`; returns `{ url, apiKey, stop }`. */
export async function start({ image, pin, workDir, name }) {
  const config = join(workDir, 'config');
  const media = join(workDir, 'media');
  mkdirSync(config, { recursive: true });
  for (const f of LIBRARY.files) {
    mkdirSync(join(media, f.slice('/media/'.length, f.lastIndexOf('/'))), { recursive: true });
  }
  const { uid, gid } = ids();
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  for (const f of LIBRARY.files) {
    await docker(
      'run',
      '--rm',
      '--user',
      `${uid}:${gid}`,
      '--entrypoint',
      '/bin/ffmpeg',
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
    hostname: 'emby',
    port: PORT,
    env: { UID: uid, GID: gid },
    volumes: { [config]: '/config', [media]: '/media' },
  });
  const url = await baseUrl(name, PORT);
  const api = `${url}/emby`;
  await waitFor('Emby to start', async () =>
    (await http(`${api}/System/Info/Public`))?.Version ? true : undefined,
  );
  const client = { 'X-Emby-Authorization': CLIENT };
  // The first-run wizard, then a throwaway user to create the API key with.
  const password = randomBytes(12).toString('hex');
  await http(`${api}/Startup/Configuration`, {
    method: 'POST',
    headers: client,
    body: { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' },
  });
  await http(`${api}/Startup/User`, { headers: client });
  await http(`${api}/Startup/User`, {
    method: 'POST',
    headers: client,
    body: { Name: 'recorder', Password: password },
  });
  await http(`${api}/Startup/RemoteAccess`, {
    method: 'POST',
    headers: client,
    body: { EnableRemoteAccess: false, EnableAutomaticPortMapping: false },
  });
  await http(`${api}/Startup/Complete`, { method: 'POST', headers: client });
  const session = await http(`${api}/Users/AuthenticateByName`, {
    method: 'POST',
    headers: client,
    body: { Username: 'recorder', Pw: password },
  });
  const auth = { ...client, 'X-Emby-Token': session.AccessToken };
  await http(`${api}/Auth/Keys?App=transcoda-recorder`, { method: 'POST', headers: auth });
  const keys = await http(`${api}/Auth/Keys`, { headers: auth });
  const apiKey = keys.Items?.find((k) => k.AppName === 'transcoda-recorder')?.AccessToken;
  if (!apiKey) throw new Error('Emby created no API key');

  for (const lib of LIBRARY.libraries) {
    const q = new URLSearchParams({
      Name: lib.name,
      CollectionType: lib.type,
      RefreshLibrary: 'false',
    });
    await http(`${api}/Library/VirtualFolders?${q}`, {
      method: 'POST',
      headers: auth,
      body: { LibraryOptions: { PathInfos: [{ Path: lib.path }], TypeOptions: NO_INTERNET } },
    });
  }
  await http(`${api}/Library/Refresh`, { method: 'POST', headers: auth });
  await waitFor(
    'Emby to scan the library',
    async () => {
      const q = new URLSearchParams({ Recursive: 'true', Fields: 'Path', IsFolder: 'false' });
      const items = await http(`${api}/Items?${q}`, { headers: auth });
      const paths = new Set((items.Items ?? []).map((i) => i.Path));
      return LIBRARY.files.every((f) => paths.has(f)) ? true : undefined;
    },
    { everyMs: 2000 },
  );
  // Let the scan's follow-up work (media info, the library's own refresh) settle.
  await waitFor(
    'Emby to finish its library tasks',
    async () => {
      const tasks = await http(`${api}/ScheduledTasks?IsHidden=false`, { headers: auth });
      return tasks.every((t) => t.State === 'Idle') ? true : undefined;
    },
    { everyMs: 2000 },
  );
  return { url, apiKey, stop: () => remove(name) };
}
