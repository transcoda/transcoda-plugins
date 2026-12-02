# Recorded service answers

A plugin's tests can run against what a real service answered, once per service version, instead
of against responses written by hand. The answers are recorded from the real service running in a
container, saved as fixtures, and replayed on every test run. When an upstream release renames a
field or drops an endpoint, re-recording shows it in the diff, and the replay tests show whether
the plugin still works.

Sonarr, Radarr, Emby, Jellyfin, ntfy, Apprise, Bazarr and Seerr use it today. The other plugins
(Plex and the hosted services) still use the hand-written responses in `test/fixtures/` and move
over one at a time ([#114](https://github.com/transcoda/transcoda-plugins/issues/114)).

## How it fits together

```
plugins/<plugin>/
  fixtures/versions.json              the version matrix: per service, the lines tested and
                                      the exact build each line is pinned to
  fixtures/<service>/<line>/<case>.json   one recorded case: the requests and the answers
  src/recorded.test.ts                the cases, run once per line
packages/test-utils/src/replay/       the harness (`@transcoda/plugin-test-utils/replay`)
scripts/record/record.mjs             the recorder (`pnpm record <plugin>`)
scripts/record/services/<service>.mjs starts the service's image with a small seeded library
scripts/record/secret-scan.mjs        fails a recording that holds anything token-like
scripts/record/upstream.mjs           moves the pins to the newest upstream builds
.github/workflows/record.yml          does all of that once a month and opens a pull request
```

On a normal `pnpm test`, every case runs once per line in the matrix. Its plugin context answers
each request from that line's fixture. A request the fixture does not have fails the test with
the service version, the method and the path:

```
Sonarr 4.0.20.3014: unrecorded request GET /api/v3/series?id=3 in case "rescan"
(fixtures/sonarr/4.0/rescan.json); record it with `pnpm record <plugin> --line 4.0`
```

So does a recorded request the plugin no longer makes, and a request sent with other `auth` than
the recording. Each recorded request answers once, in the order recorded, so a poll replays the
same sequence of answers the service gave.

Answers are handed to the plugin the way Transcoda's plugin host does it. With `accept: 'json'`
(the default) a JSON body is parsed; a success (2xx) whose body is not JSON fails with a `failed`
fetch error; an error answer (any other status) whose body is not JSON comes with its status and
the body as a string. `accept: 'text'` gets the text, `accept: 'none'` gets no body, and a 429 is
a `rate-limited` error.

### Which host

That error answer in text is new in Transcoda 0.13.0 (core's `main` has it). Older hosts fail the
request with a `failed` fetch error before the plugin sees the status, so a plugin there cannot
tell a wrong key from an unreachable server when the service answers it in plain text, as Emby
does. Replay acts like the newest host. A plugin runs on every core its SDK range allows, so a case
can also say what an older host hands it, with `core`:

```ts
const c = line.case('unauthorized', { settings: { apiKey: 'not-the-api-key' }, core: '0.12.0' });
```

The tests do not run inside core's host (they use the SDK from npm), so the core version CI checks
out (`main`, `v0.7.0` and the others in `ci.yml`) does not change what replay does: every job
replays the same way, and a case that pins an older host runs in all of them.

## The version matrix

`fixtures/versions.json` lists, per service, the image, its channels and the lines:

```json
{
  "services": {
    "sonarr": {
      "title": "Sonarr",
      "image": "linuxserver/sonarr",
      "channels": {
        "stable": { "pointer": "latest", "tag": "^(\\d+\\.\\d+\\.\\d+\\.\\d+)-ls\\d+$" },
        "develop": { "pointer": "develop", "tag": "^develop-(\\d+\\.\\d+\\.\\d+\\.\\d+)-ls\\d+$" }
      },
      "lines": [
        {
          "line": "4.0",
          "channel": "stable",
          "version": "4.0.20.3014",
          "tag": "4.0.20.3014-ls7",
          "digest": "sha256:5c94…"
        }
      ],
      "normalize": { "ids": [{ "path": "^/api/v3/command", "keys": ["id"] }], "volatile": ["buildTime"] }
    }
  }
}
```

- **A line** is a minor version (`4.0`, `4.10`), pinned to one exact build: the version the service
  reports, the image tag and its digest. The recorder pulls by the digest. Normally the pin is the
  newest patch on that line.
- **Channels** say how to find new builds on Docker Hub. `pointer` is the moving tag that points at
  the channel's newest build; `tag` is a regular expression over tag names whose first group is the
  version. List the most stable channel first.
- **`parts`**, optional: how many numbers the version the service reports has, when its tags carry
  fewer. Jellyfin tags `12.4.0` as `12.4.<build date>`, so its channel has `"parts": 3`.
- **Which lines:** the current stable line and the one before. Sonarr has only one stable line
  (`4.0`), so its second line is the next major on its `develop` channel (`5.0`), which says early
  whether the plugin works with it. Radarr (`linuxserver/radarr`), Emby (`emby/embyserver`),
  Jellyfin (`jellyfin/jellyfin`), ntfy (`binwiederhier/ntfy`), Apprise (`caronc/apprise`, the
  Apprise API server), Bazarr (`linuxserver/bazarr`) and Seerr (`seerr/seerr`, which Jellyseerr and
  Overseerr became) have two stable lines each; `fixtures/versions.json` says which.

### Adding and dropping a line

To add a line by hand, add an entry with the newest build on it (its tag and digest from Docker
Hub, `docker buildx imagetools inspect <image>:<tag>` prints the digest) and record it:
`pnpm record <plugin> --line <line>`. The monthly workflow adds a line on its own when a channel's
pointer moves to a line the matrix does not have yet.

A line leaves the matrix only by a deliberate change: upstream ended it, or the plugin no longer
supports it. Delete its entry and its `fixtures/<service>/<line>/` folder, and add a release note
that says the plugin is no longer tested with that version.

## Writing a recorded case

```ts
import { serviceLines } from '@transcoda/plugin-test-utils/replay';

const lines = serviceLines(new URL('../fixtures/', import.meta.url), 'sonarr');

describe.each(lines)('$label', (line) => {
  it('the connection test passes and reports the version', async () => {
    const c = line.case('integration-test');
    const r = await runTest(integration, c.ctx);
    c.done();
    expect(r).toMatchObject({ ok: true, version: line.version });
  });
});
```

- `line.case(name, { settings, mappings, core })` gives a plugin context (`c.ctx`, a
  `fakePluginContext`) whose `url` and `apiKey` settings point at the line's service. `settings`
  adds to them, or replaces the key: `{ settings: { apiKey: 'not-the-api-key' } }` records a
  rejected key. A plugin whose secret has another name passes it on:
  `{ settings: { token: line.settings.apiKey } }` (ntfy), `{ settings: { configKey: line.settings.apiKey } }`
  (Apprise). `core` is the host to act like ("Which host" above).
- Call `c.done()` once the plugin is finished and before the assertions: while recording it saves
  the fixture (also when an assertion then fails, so you can look at what the service sent); on
  replay it fails when a request had no answer or a recorded request was not made.
- Assert on what holds for every line: compare versions with `line.version` and addresses with
  `line.settings.url`, both of which differ between recording and replay.
- `line.recording` is true while recording. A step that polls with a timer needs fake timers on
  replay only (`if (!line.recording) vi.useFakeTimers()`); see `plugins/sonarr/src/recorded.test.ts`.
- Cases run in order against one container per line, so a case that changes the library (deletes a
  file, starts a search) affects the cases after it. Keep such cases last, or leave them to the
  hand-written tests.
- The seeded library is described at the top of `scripts/record/services/<service>.mjs`. Its titles
  are invented, like every title in this repository.

Recorded cases cover what the real service does. Failures a service cannot be made to produce on
demand (a timeout, a 500, an unreachable host) stay in the plugin's other tests, on scripted
responses.

## Recording

You need Docker. Then:

```bash
pnpm record sonarr               # every line of every service the plugin uses
pnpm record emby --line 4.10     # one line
```

For each line the recorder pulls the pinned image, starts it with the seeded library, runs the
plugin's `src/recorded.test.ts` (and any `src/*.recorded.test.ts`) against it, and removes the
container. It replaces the line's folder, so a case you deleted disappears with it. Then it scans
what it wrote for secrets, formats the fixtures with Biome and replays them once. Exit status 0
means recorded and replayed; 1, a secret was found or a service did not start; 2, recorded, but a
case failed (against the service, or on replay).

Look at the diff before you commit it. A re-recording of the same build should change nothing.

### Normalizing

Before a fixture is saved, values that change from run to run, or that must not be published, are
replaced by placeholders. Replay puts its own values back where a placeholder stands.

| What | Becomes |
| --- | --- |
| The `url` setting (the container's address), and its host and port | `{{base}}`, `{{host}}` |
| The API key | `{{apiKey}}` (only the key the recorder generated; any other value is kept) |
| The pinned version, wherever it appears | `{{version}}` |
| A timestamp (a whole string such as `2026-12-02T01:28:01Z`, or `2026-12-02 02:22:21,257` in a Python log line) | `2000-01-01T00:00:00Z`, same shape |
| A GUID or a hex string of 32 characters or more | `00000000000000000000000000000001`, numbered, same shape |
| An IPv4 address (not loopback or broadcast) | `192.0.2.10`, `192.0.2.11`, … |

The matrix's `normalize` adds rules for the service:

- `ids`: JSON keys that hold ids the service generates (`{ "keys": ["Id", "ParentId"] }`), with an
  optional `path` (a regular expression) when only some answers' ids count. Each id becomes
  `1001`, `1002`, … in the order they first appear (`id-1001` for one that is not a number), and the
  same placeholder replaces it in later request paths and in query parameters whose name ends in
  `id` or `ids`.
- `volatile`: JSON keys whose value changes from run to run (build times, free space):
  `{{volatile}}`, `0`, `false` or empty by type.
- `omit`: JSON keys left out of answers, for a value the service sends only sometimes (Sonarr's
  progress `message` on a command).
- `unordered`: lists whose order means nothing, which the service may send in a different order
  each run; sorted. A string is a JSON key, in every answer (`"unordered": ["data"]`). An object
  names a request path, as a regular expression, and sorts only in its answers: the lists under
  its `keys` (`{ "path": "^/emby/Library/VirtualFolders/Query$", "keys": ["Items"] }`), or, with
  no `keys`, the answer itself when it is a list (`{ "path": "^/Library/VirtualFolders$" }`).
  A list is sorted before its ids and hex values get their placeholders, by each item as it reads
  with all of those masked, so the same items in any order give the same file, numbering
  included, and so do the later request paths that use those ids. Items that differ only in such
  values keep the order the service sent.

These rules apply to answers. Requests keep what the plugin sent, apart from the base, the key, the
version and ids.

### The secret scan

After recording, `scripts/record/secret-scan.mjs` fails when a fixture still holds a GUID or long
hex value that is not a placeholder, a JSON web token, an `Authorization` value, a known token
prefix, a long mixed-case string that looks random, a MAC address, a home directory, an IP address
outside the documentation ranges, or the recording's own API key or the recording machine's host
name. Fix the `normalize` rules and record again; never edit a value out by hand only.
`pnpm check` runs the scan over every committed fixture too.

## Adding a service

Write `scripts/record/services/<service>.mjs` exporting
`start({ image, pin, workDir, name })`, which starts the container (the helpers in
`scripts/record/docker.mjs`), seeds a small library with invented titles, creates or reads an API
key (or whatever secret the plugin sends: an ntfy access token, an Apprise configuration key), and
returns `{ url, apiKey, stop }`. Keep the container's hostname fixed (it ends up in some answers)
and turn off anything that fetches metadata from the internet, so nothing about a real title can
be recorded. An image without a PUID setting runs as the recording user (`user` in `run`), so the
files it writes can be removed. When `start` fails half-way, it removes what it started.
`scripts/record/record.test.mjs` checks that every service in a matrix has one.

A service that delivers to others needs something to deliver to: Apprise's recorder starts an ntfy
server next to it on a network of their own (`network` in `docker.mjs`), so a notification is
really delivered and nothing leaves the machine.

A service that only answers about what other services told it needs those next to it, pinned by
digest in its recorder like the service itself and seeded by their own recorders (a `network`
argument puts them on the recording's network):

- **Bazarr** syncs with a Sonarr and a Radarr (`sonarr.mjs`, `radarr.mjs`). The videos are
  replaced by short test videos made with the Bazarr image's ffmpeg, with subtitle files next to
  them and a subtitle track inside one, so Bazarr has subtitles to list.
- **Seerr** is set up through its first-run sign-in with a Jellyfin administrator (`jellyfin.mjs`).
  It also looks every title up on TMDB, and real TMDB answers would put real titles into the
  fixtures, so the recording answers it from an invented catalogue instead:
  `scripts/record/stubs/tmdb.mjs`, run with the Seerr image's own Node as `api.themoviedb.org` on
  the recording's network, over HTTPS with a certificate made for the recording (`openssl`) that
  Seerr trusts. The fixtures hold Seerr's real answers about those invented titles.

Hosted services (Discord, Slack, TMDB) have no versions to choose and need a key stored as a CI
secret; they are not covered yet.

## The monthly workflow

`.github/workflows/record.yml` runs on the 3rd of every month (and by hand, for all plugins or one).
Its `record` job, with a read-only token:

1. moves every line to the newest build on it, and adds the line a channel's pointer moved to
   (`scripts/record/upstream.mjs --write`; a rebuild of the same version, such as a new
   linuxserver `-ls` tag, does not count);
2. records every plugin's lines;
3. scans every fixture for secrets once more;
4. hands the changes to fixtures and matrices on as a patch.

When the patch is empty, the run ends there. Otherwise the `pull-request` job, which runs no
repository code, applies it on a branch `record/<date>-<run id>` and opens a pull request
"Tests: record the service fixtures again (<date>)" with the `no user-facing change` label. GitHub
starts no workflows for a pull request opened with the workflow's token: close and reopen it to run
CI. If a case failed against a new build, the pull request says so; fix the plugin there, or keep
the line on its old build and say why. A secret found by the scan fails the run, and no pull request
is opened.

## For third-party plugins

The harness is plain test code: `packages/test-utils/src/replay/` and `scripts/record/` work in a
plugin repository of your own if you copy them (both are GPL-3.0-only). You need `@transcoda/sdk`
for its testing helpers, Vitest, Docker for recording, and Node 26 (the Sonarr recorder writes its
database with `node:sqlite`). Keep the fixture layout, `fixtures/<service>/<line>/`, so the
fixtures read the same everywhere.
