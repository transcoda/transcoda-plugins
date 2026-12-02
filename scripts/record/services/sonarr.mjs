// Starts a Sonarr container (the linuxserver image) with a small seeded library and hands its
// address and its own generated API key to the recorder.
//
// The library: root folder /tv with two invented series. "The Larchwood Files" (Japanese) has
// two episodes with files on disk; "Marrow Creek" (English) has none. Sonarr only adds a series it
// can look up on its metadata server, which an invented title is not, so the series and episodes
// are written into Sonarr's database while it is stopped; a RescanSeries then imports the files
// the way it would for a real library.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { baseUrl, docker, http, ids, imageRef, remove, run, waitFor } from '../docker.mjs';

const PORT = 8989;

export const LIBRARY = {
  root: '/tv',
  series: [
    {
      tvdbId: 2000000001,
      title: 'The Larchwood Files',
      sortTitle: 'larchwood files',
      slug: 'the-larchwood-files',
      cleanTitle: 'thelarchwoodfiles',
      originalLanguage: 8, // Japanese
      episodes: [
        { n: 1, title: 'Pilot', file: 'The Larchwood Files - S01E01 - Pilot WEBDL-1080p.mkv' },
        {
          n: 2,
          title: 'The Second Door',
          file: 'The Larchwood Files - S01E02 - The Second Door WEBDL-1080p.mkv',
        },
      ],
    },
    {
      tvdbId: 2000000002,
      title: 'Marrow Creek',
      sortTitle: 'marrow creek',
      slug: 'marrow-creek',
      cleanTitle: 'marrowcreek',
      originalLanguage: 1, // English
      episodes: [],
    },
  ],
};

function apiKeyOf(configDir) {
  const xml = readFileSync(join(configDir, 'config.xml'), 'utf8');
  const key = /<ApiKey>([^<]+)<\/ApiKey>/.exec(xml)?.[1];
  if (!key) throw new Error('Sonarr wrote no API key yet');
  return key;
}

function seedDatabase(file) {
  const db = new DatabaseSync(file);
  const added = '2026-01-01 00:00:00Z';
  const insertSeries = db.prepare(
    `INSERT INTO Series (TvdbId, TvRageId, TvMazeId, TmdbId, ImdbId, Title, TitleSlug, CleanTitle,
       SortTitle, Status, Overview, Images, Path, Monitored, SeasonFolder, Runtime, SeriesType,
       UseSceneNumbering, Year, Seasons, Actors, Ratings, Genres, QualityProfileId, Tags, Added,
       OriginalLanguage, MonitorNewItems)
     VALUES (?, 0, 0, 0, '', ?, ?, ?, ?, 0, '', '[]', ?, 1, 1, 30, 0, 0, 2024, ?, '[]',
       '{"votes":0,"value":0}', '[]', 1, '[]', ?, ?, 0)`,
  );
  const insertEpisode = db.prepare(
    `INSERT INTO Episodes (SeriesId, SeasonNumber, EpisodeNumber, Title, Overview, EpisodeFileId,
       Monitored, AirDateUtc, AirDate, UnverifiedSceneNumbering, Runtime, Ratings, Images)
     VALUES (?, 1, ?, ?, '', 0, 1, ?, ?, 0, 30, '{"votes":0,"value":0}', '[]')`,
  );
  for (const s of LIBRARY.series) {
    const seasons = JSON.stringify([{ seasonNumber: 1, monitored: true }]);
    const { lastInsertRowid: id } = insertSeries.run(
      s.tvdbId,
      s.title,
      s.slug,
      s.cleanTitle,
      s.sortTitle,
      `${LIBRARY.root}/${s.title}`,
      seasons,
      added,
      s.originalLanguage,
    );
    for (const e of s.episodes) {
      const day = `2024-01-${String(e.n).padStart(2, '0')}`;
      insertEpisode.run(id, e.n, e.title, `${day} 00:00:00Z`, day);
    }
  }
  db.close();
}

/**
 * Starts Sonarr from `pin` in `workDir`; returns `{ url, apiKey, stop }`. `network`, when set, is a
 * network from `network()` in docker.mjs, where another recording's service reaches it by its hostname.
 */
export async function start({ image, pin, workDir, name, network }) {
  const config = join(workDir, 'config');
  const tv = join(workDir, 'tv');
  mkdirSync(config, { recursive: true });
  for (const s of LIBRARY.series) {
    const season = join(tv, s.title, 'Season 01');
    mkdirSync(season, { recursive: true });
    // Sonarr imports an existing file in the series folder without reading it as video.
    for (const e of s.episodes) writeFileSync(join(season, e.file), randomBytes(64 * 1024));
  }
  const { uid, gid } = ids();
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  await run({
    name,
    image: ref,
    hostname: 'sonarr',
    network,
    port: PORT,
    env: { PUID: uid, PGID: gid, TZ: 'Etc/UTC' },
    volumes: { [config]: '/config', [tv]: LIBRARY.root },
  });
  const up = async () => {
    const url = await baseUrl(name, PORT);
    await waitFor('Sonarr to start', async () => ((await http(`${url}/ping`)) ? url : undefined));
    return url;
  };
  let url = await up();
  const apiKey = await waitFor('Sonarr to write its API key', async () => apiKeyOf(config));
  const headers = { 'X-Api-Key': apiKey };
  await http(`${url}/api/v3/rootfolder`, { method: 'POST', headers, body: { path: LIBRARY.root } });

  await docker('stop', '-t', '30', name);
  seedDatabase(join(config, 'sonarr.db'));
  await docker('start', name);
  url = await up();

  const series = await http(`${url}/api/v3/series`, { headers });
  for (const s of series) {
    const cmd = await http(`${url}/api/v3/command`, {
      method: 'POST',
      headers,
      body: { name: 'RescanSeries', seriesId: s.id },
    });
    await waitFor(`the rescan of ${s.title}`, async () => {
      const now = await http(`${url}/api/v3/command/${cmd.id}`, { headers });
      if (now.status === 'failed') throw new Error(`rescan of ${s.title} failed`);
      return now.status === 'completed' ? true : undefined;
    });
  }
  const expected = LIBRARY.series.reduce((n, s) => n + s.episodes.length, 0);
  let files = 0;
  for (const s of series) {
    files += (await http(`${url}/api/v3/episodefile?seriesId=${s.id}`, { headers })).length;
  }
  if (files !== expected)
    throw new Error(`Sonarr imported ${files} episode files, not ${expected}`);
  return { url, apiKey, stop: () => remove(name) };
}
