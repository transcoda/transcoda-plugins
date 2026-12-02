// The version matrix: plugins/<name>/fixtures/versions.json lists, per service, the minor lines the
// plugin is tested against, each pinned to one exact build (an image tag and its digest).
import { readFileSync } from 'node:fs';

/** How the recorder makes a fixture stable (see docs/recording.md, "Normalizing"). */
export interface NormalizeRules {
  /**
   * Fields that hold ids the service generates. `keys` are JSON keys; `path`, when set, is a
   * regular expression a request path must match for its answer's ids to count. Each id is
   * replaced by the same placeholder everywhere in the case, also in later request paths and in
   * query parameters whose name ends in `id` or `ids`.
   */
  ids?: { path?: string; keys: string[] }[];
  /** JSON keys whose values change from run to run (build times, uptimes): replaced by a placeholder. */
  volatile?: string[];
  /**
   * JSON keys left out of answers altogether: a value the service sends only sometimes, such as a
   * progress message that depends on how far a command got when it was polled.
   */
  omit?: string[];
  /**
   * Lists whose order means nothing: sorted, before their ids are numbered. A string is a JSON key,
   * in every answer; an object names a request path (a regular expression) and, in its answers,
   * sorts the lists under `keys`, or with no `keys` the answer itself when it is a list.
   */
  unordered?: (string | UnorderedRule)[];
}

/** An `unordered` rule for the answers to some paths only (docs/recording.md, "Normalizing"). */
export interface UnorderedRule {
  path: string;
  keys?: string[];
}

export interface LinePin {
  /** The minor line, e.g. `4.0`: the fixture folder `fixtures/<service>/<line>/`. */
  line: string;
  /** Which channel of the image the line follows (a key of `channels`). */
  channel: string;
  /** The exact build the line is pinned to, as the service reports it, e.g. `4.0.20.3014`. */
  version: string;
  /** The image tag of that build, and the digest it had when it was recorded. */
  tag: string;
  digest: string;
}

export interface ChannelSpec {
  /** A moving tag that points at the newest build of the channel, e.g. `latest`. */
  pointer: string;
  /** Regular expression over tag names; its first group is the version. */
  tag: string;
  /**
   * How many numbers the service's version has, when the tags carry fewer: a tag version is filled
   * up with `.0` to this many (Jellyfin tags its `12.4.0` as `12.4.<build date>`).
   */
  parts?: number;
}

export interface ServiceMatrix {
  /** The service's name in test names and failures, e.g. `Sonarr`. */
  title?: string;
  /** The image to pull, without tag, e.g. `linuxserver/sonarr` (Docker Hub). */
  image: string;
  channels: Record<string, ChannelSpec>;
  lines: LinePin[];
  normalize?: NormalizeRules;
}

export interface VersionMatrix {
  services: Record<string, ServiceMatrix>;
}

/** Reads `versions.json` from a plugin's fixtures folder. */
export function loadMatrix(fixturesDir: URL): VersionMatrix {
  const raw = JSON.parse(readFileSync(new URL('versions.json', fixturesDir), 'utf8')) as unknown;
  if (typeof raw !== 'object' || raw === null || !('services' in raw)) {
    throw new Error(`${fixturesDir.pathname}versions.json has no "services"`);
  }
  return raw as VersionMatrix;
}
