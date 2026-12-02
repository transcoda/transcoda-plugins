// Starts a Bazarr container (the linuxserver image) with Sonarr and Radarr next to it, and hands
// Bazarr's address and an API key the recorder chose to the recorder.
//
// Bazarr knows only what Sonarr and Radarr tell it, so the recording starts both, pinned like the
// services and seeded by their own recorders (sonarr.mjs: "The Larchwood Files" with two episodes
// on disk and "Marrow Creek" with none; radarr.mjs: "The Glass Orchard (2021)" with a file and
// "Marrow Creek (2019)" without), on a network of their own. Bazarr sees their folders under the
// same paths, /tv and /movies.
//
// The videos are replaced by two-second test videos made with the Bazarr image's own ffmpeg, so
// Bazarr can read their tracks. Subtitles: the first episode has an English and a forced German
// file next to it; the second episode has a French track inside it; the movie has a
// hearing-impaired English file. Bazarr lists tracks inside a video for every language
// (`embedded_subs_show_desired` off). It has no subtitle provider, so it never searches anywhere,
// and analytics are off.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { baseUrl, docker, http, ids, imageRef, network, remove, run, waitFor } from '../docker.mjs';
import { LIBRARY as MOVIES, start as startRadarr } from './radarr.mjs';
import { LIBRARY as SHOWS, start as startSonarr } from './sonarr.mjs';

const PORT = 6767;

/** Sonarr and Radarr for Bazarr to sync with, pinned like the services: Sonarr 4.0, Radarr 7.0. */
const SONARR = {
  image: 'linuxserver/sonarr',
  pin: {
    tag: '4.0.20.3014-ls7',
    digest: 'sha256:5c943771636f8f13b833efc0eae81b9373737435a262503a29157842c052ed0b',
  },
};
const RADARR = {
  image: 'linuxserver/radarr',
  pin: {
    tag: '7.0.3.10918-ls329',
    digest: 'sha256:77dff080a4596fc5d13ed3af0753aa34747d7b600b8d7b831b6f5bb9e1cbeb9b',
  },
};

const SRT = '1\n00:00:01,000 --> 00:00:02,000\nHello.\n';

/**
 * The videos, by their path below the library root: the subtitle files next to each (`en`,
 * `de.forced`) and the language of a subtitle track inside it.
 */
export const VIDEOS = {
  tv: {
    'The Larchwood Files/Season 01/The Larchwood Files - S01E01 - Pilot WEBDL-1080p.mkv': {
      files: ['en', 'de.forced'],
    },
    'The Larchwood Files/Season 01/The Larchwood Files - S01E02 - The Second Door WEBDL-1080p.mkv':
      { files: [], track: 'fre' },
  },
  movies: {
    'The Glass Orchard (2021)/The Glass Orchard (2021) WEBDL-1080p.mkv': { files: ['en.hi'] },
  },
};

/** Writes the test videos and the subtitle files next to them into `dir` (mounted as /media). */
async function writeVideos(ref, dir, videos) {
  const { uid, gid } = ids();
  writeFileSync(join(dir, 'track.srt'), SRT);
  for (const [video, { files, track }] of Object.entries(videos)) {
    mkdirSync(dirname(join(dir, video)), { recursive: true });
    const input = ['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=2'];
    const subtitle =
      track === undefined
        ? []
        : ['-i', '/media/track.srt', '-map', '0:v', '-map', '1:s', '-c:s', 'srt'];
    const language = track === undefined ? [] : ['-metadata:s:s:0', `language=${track}`];
    await docker(
      'run',
      '--rm',
      '--user',
      `${uid}:${gid}`,
      '--entrypoint',
      '/usr/bin/ffmpeg',
      '-v',
      `${dir}:/media`,
      ref,
      '-loglevel',
      'error',
      '-y',
      ...input,
      ...subtitle,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      ...language,
      `/media/${video}`,
    );
    for (const tag of files) {
      writeFileSync(join(dir, `${video.slice(0, -'.mkv'.length)}.${tag}.srt`), SRT);
    }
  }
}

/** Bazarr fills in every other setting with its default and keeps these. */
function config({ apiKey, sonarrKey, radarrKey }) {
  return [
    'analytics:',
    '  enabled: false',
    'auth:',
    `  apikey: ${apiKey}`,
    'general:',
    '  use_sonarr: true',
    '  use_radarr: true',
    '  auto_update: false',
    '  embedded_subs_show_desired: false',
    'sonarr:',
    '  ip: sonarr',
    '  port: 8989',
    `  apikey: ${sonarrKey}`,
    'radarr:',
    '  ip: radarr',
    '  port: 7878',
    `  apikey: ${radarrKey}`,
    '',
  ].join('\n');
}

/** Starts Bazarr from `pin`; returns `{ url, apiKey, stop }`. */
export async function start({ image, pin, workDir, name }) {
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  const sonarrName = `${name}-sonarr`;
  const radarrName = `${name}-radarr`;
  // An interrupted recording can leave the containers behind, and a network with a container
  // still on it cannot be removed and created again.
  for (const c of [name, sonarrName, radarrName]) await remove(c);
  const net = await network(`${name}-net`);
  const stop = async () => {
    for (const c of [name, sonarrName, radarrName]) await remove(c);
    await net.remove();
  };
  try {
    const sonarrDir = join(workDir, 'sonarr');
    const radarrDir = join(workDir, 'radarr');
    const sonarr = await startSonarr({
      ...SONARR,
      workDir: sonarrDir,
      name: sonarrName,
      network: net.name,
    });
    const radarr = await startRadarr({
      ...RADARR,
      workDir: radarrDir,
      name: radarrName,
      network: net.name,
    });
    const tv = join(sonarrDir, 'tv');
    const movies = join(radarrDir, 'movies');
    await writeVideos(ref, tv, VIDEOS.tv);
    await writeVideos(ref, movies, VIDEOS.movies);

    const configDir = join(workDir, 'bazarr');
    mkdirSync(join(configDir, 'config'), { recursive: true });
    const apiKey = randomBytes(16).toString('hex');
    writeFileSync(
      join(configDir, 'config', 'config.yaml'),
      config({ apiKey, sonarrKey: sonarr.apiKey, radarrKey: radarr.apiKey }),
    );
    const { uid, gid } = ids();
    await run({
      name,
      image: ref,
      hostname: 'bazarr',
      port: PORT,
      network: net.name,
      env: { PUID: uid, PGID: gid, TZ: 'Etc/UTC' },
      volumes: { [configDir]: '/config', [tv]: SHOWS.root, [movies]: MOVIES.root },
    });
    const url = await baseUrl(name, PORT);
    const headers = { 'X-API-KEY': apiKey };
    await waitFor('Bazarr to start', async () =>
      (await http(`${url}/api/system/status`, { headers }))?.data ? true : undefined,
    );
    await sync(url, headers);
    return { url, apiKey, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

/** Runs one of Bazarr's scheduled tasks now (its API takes a form, not JSON). */
async function task(url, headers, taskid) {
  const res = await fetch(`${url}/api/system/tasks`, {
    method: 'POST',
    headers,
    body: new URLSearchParams({ taskid }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Bazarr task ${taskid} answered ${res.status}`);
}

/** Every episode and movie Bazarr lists. */
async function listed(url, headers) {
  const series = await http(`${url}/api/series?start=0&length=-1`, { headers });
  const q = series.data.map((s) => `seriesid[]=${s.sonarrSeriesId}`).join('&');
  const episodes = q === '' ? [] : (await http(`${url}/api/episodes?${q}`, { headers })).data;
  const movies = (await http(`${url}/api/movies?start=0&length=-1`, { headers })).data;
  return { series: series.data, episodes, movies };
}

const subtitleCount = (rows) => rows.reduce((n, r) => n + (r.subtitles ?? []).length, 0);
const wantedCount = (videos) =>
  Object.values(videos).reduce((n, v) => n + v.files.length + (v.track ? 1 : 0), 0);

/** Has Bazarr sync both libraries and index the subtitles, and waits until it lists them all. */
async function sync(url, headers) {
  await task(url, headers, 'update_series');
  await task(url, headers, 'update_movies');
  const episodes = SHOWS.series.flatMap((s) => s.episodes).length;
  await waitFor(
    'Bazarr to sync with Sonarr and Radarr',
    async () => {
      const now = await listed(url, headers);
      const done =
        now.series.length === SHOWS.series.length &&
        now.movies.length === MOVIES.movies.filter((m) => m.file !== null).length &&
        now.episodes.length === episodes;
      return done ? true : undefined;
    },
    { everyMs: 2000 },
  );
  // A sync indexes the subtitles of what it adds; the full scans make sure of it.
  await task(url, headers, 'series_full_scan_subtitles');
  await task(url, headers, 'movies_full_scan_subtitles');
  await waitFor(
    'Bazarr to index the subtitles',
    async () => {
      const now = await listed(url, headers);
      const done =
        subtitleCount(now.episodes) === wantedCount(VIDEOS.tv) &&
        subtitleCount(now.movies) === wantedCount(VIDEOS.movies);
      return done ? true : undefined;
    },
    { everyMs: 2000 },
  );
}
