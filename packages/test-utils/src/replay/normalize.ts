// Turns a live recording into a stable fixture: values that change from run to run (timestamps,
// generated ids, keys and tokens, the server's version and address) become fixed placeholders, so
// re-recording the same build gives the same file and a diff shows only real API changes.
import type { PluginFetchInput, PluginFetchResponse } from '@transcoda/sdk';
import type { RawAnswer } from './live.ts';
import type { NormalizeRules } from './matrix.ts';

export type JsonValue = PluginFetchResponse['body'];

export interface RecordedRequest {
  method: string;
  /** The path and query below the plugin's `url` setting, e.g. `/api/v3/series?id=1`. */
  path: string;
  body?: JsonValue;
  auth?: PluginFetchInput['auth'];
}

/** What the service answered: `body` when the answer was JSON, else its `text` (`""` when empty). */
export interface RecordedResponse {
  status: number;
  headers: Record<string, string>;
  body?: JsonValue;
  text?: string;
}

export interface Interaction {
  request: RecordedRequest;
  response: RecordedResponse;
}

/** The live values a recording must not keep: they come back as these placeholders on replay. */
export interface LiveValues {
  /** The plugin's `url` setting during the recording (the container's address). */
  baseUrl: string;
  /** The service's API key or token. */
  apiKey: string;
  /** The exact build the service reports, e.g. `4.0.20.3014`. */
  version: string;
}

export const PLACEHOLDER = {
  base: '{{base}}',
  host: '{{host}}',
  apiKey: '{{apiKey}}',
  version: '{{version}}',
  volatile: '{{volatile}}',
} as const;

// The fraction may follow a comma, as in Python's log lines (`2026-12-02 02:22:21,257`).
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})([T ])(\d{2}:\d{2}:\d{2})([.,]\d+)?(Z|[+-]\d{2}:?\d{2})?$/;
const GUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LONG_HEX = /\b[0-9a-f]{32,}\b/gi;
const IPV4 = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;
/** Addresses that say nothing about the machine that recorded: kept as they are. */
const KEPT_IPS = new Set(['0.0.0.0', '127.0.0.1', '255.255.255.255']);
const DOC_IP = /^(192\.0\.2|198\.51\.100|203\.0\.113)\./;

/** A hex or GUID value with at most two distinct characters (all zeros, say) is no secret. */
const lowEntropy = (s: string) => new Set(s.replace(/-/g, '').toLowerCase()).size <= 2;
/** A placeholder `hexFor` wrote: a zero-padded counter (`…0012`), left as it is. */
const counter = (s: string) => /^0{20,}[1-9]\d*$/.test(s.replace(/-/g, ''));
const keep = (s: string) => lowEntropy(s) || counter(s);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Drops trailing slashes in linear time (a `/\/+$/` regex is quadratic on many slashes). */
export function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

/** A fixed timestamp of the same shape, or null when `s` is not one. */
export function fixedTimestamp(s: string): string | null {
  const m = TIMESTAMP.exec(s);
  if (m === null) return null;
  const fraction = m[4] === undefined ? '' : `${m[4][0]}${'0'.repeat(m[4].length - 1)}`;
  return `2000-01-01${m[2]}00:00:00${fraction}${m[5] ?? ''}`;
}

/** Placeholders for one recorded case; ids, hex values and addresses map the same way throughout. */
export class Normalizer {
  private readonly ids = new Map<string, number>();
  private readonly hex = new Map<string, string>();
  private readonly ips = new Map<string, string>();
  private readonly idKeys: Set<string>;
  private readonly volatile: Set<string>;
  private readonly omit: Set<string>;
  private readonly base: string;

  constructor(
    private readonly rules: NormalizeRules,
    private readonly live: LiveValues,
  ) {
    this.idKeys = new Set((rules.ids ?? []).flatMap((r) => r.keys));
    this.volatile = new Set(rules.volatile ?? []);
    this.omit = new Set(rules.omit ?? []);
    this.base = stripTrailingSlashes(live.baseUrl);
  }

  /** Normalizes one live exchange; call in the order the plugin made them. */
  interaction(req: PluginFetchInput, raw: RawAnswer): Interaction {
    const path = this.path(req.url);
    const request: RecordedRequest = { method: req.method ?? 'GET', path };
    if (req.body !== undefined) request.body = this.json(req.body, new Set(), undefined, false);
    if (req.auth !== undefined) {
      request.auth = this.json(req.auth as JsonValue, new Set(), undefined, false) as never;
    }
    const bare = path.split('?')[0] ?? '';
    const learn = new Set(
      (this.rules.ids ?? [])
        .filter((r) => r.path === undefined || new RegExp(r.path).test(bare))
        .flatMap((r) => r.keys),
    );
    const sorted = new Set<string>();
    let sortBody = false;
    for (const rule of this.rules.unordered ?? []) {
      if (typeof rule === 'string') sorted.add(rule);
      else if (new RegExp(rule.path).test(bare)) {
        if (rule.keys === undefined) sortBody = true;
        else for (const k of rule.keys) sorted.add(k);
      }
    }
    const headers: Record<string, string> = {};
    if (raw.contentType !== null) headers['content-type'] = raw.contentType;
    const response: RecordedResponse = { status: raw.status, headers };
    const parsed = parseJson(raw.text);
    if (parsed === undefined) response.text = this.text(raw.text);
    else {
      const body = sortBody && Array.isArray(parsed) ? this.ordered(parsed, sorted) : parsed;
      response.body = this.json(body, learn, undefined, true, sorted);
    }
    return { request, response };
  }

  /** The request URL below the base, with known ids replaced in path segments and id parameters. */
  path(url: string): string {
    let rest = url.startsWith(this.base) ? url.slice(this.base.length) : this.text(url);
    if (rest === '') rest = '/';
    const q = rest.indexOf('?');
    const pathPart = q === -1 ? rest : rest.slice(0, q);
    const segments = pathPart.split('/').map((seg) => {
      const id = this.knownId(decodeURIComponent(seg));
      return id === null ? this.text(seg) : encodeURIComponent(id);
    });
    if (q === -1) return segments.join('/');
    const params = new URLSearchParams(rest.slice(q + 1));
    const out = new URLSearchParams();
    for (const [name, value] of params) {
      const isId = /ids?$/i.test(name);
      out.append(
        name,
        isId
          ? value
              .split(',')
              .map((v) => this.knownId(v) ?? v)
              .join(',')
          : this.text(value),
      );
    }
    return `${segments.join('/')}?${out.toString()}`;
  }

  private knownId(value: string): string | null {
    const n = this.ids.get(value);
    return n === undefined ? null : this.render(value, n);
  }

  private render(original: string | number, n: number): string {
    const placeholder = 1000 + n;
    return typeof original === 'number' || /^\d+$/.test(original)
      ? String(placeholder)
      : `id-${placeholder}`;
  }

  private id(value: string | number, learn: boolean): string | number {
    const key = String(value);
    let n = this.ids.get(key);
    if (n === undefined) {
      if (!learn) return value;
      n = this.ids.size + 1;
      this.ids.set(key, n);
    }
    const out = this.render(value, n);
    return typeof value === 'number' ? Number(out) : out;
  }

  /**
   * A JSON value with the rules applied; `learn` are the id keys whose new values get a
   * placeholder, `sorted` the keys whose lists are unordered (`interaction` works them out from
   * the request path). The volatile, omit and unordered rules apply to answers only, so a request
   * is compared on replay exactly as the plugin sent it.
   */
  json(
    value: JsonValue,
    learn: Set<string>,
    key?: string,
    answer = true,
    sorted: Set<string> = new Set(),
  ): JsonValue {
    if (answer && key !== undefined && this.volatile.has(key)) return volatileOf(value);
    if (
      key !== undefined &&
      this.idKeys.has(key) &&
      (typeof value === 'string' || typeof value === 'number')
    ) {
      return this.id(value, learn.has(key));
    }
    if (typeof value === 'string') return this.text(value);
    if (Array.isArray(value)) {
      const list =
        answer && key !== undefined && sorted.has(key) ? this.ordered(value, sorted, key) : value;
      return list.map((v) =>
        key !== undefined &&
        this.idKeys.has(key) &&
        (typeof v === 'string' || typeof v === 'number')
          ? this.id(v, learn.has(key))
          : this.json(v, learn, undefined, answer, sorted),
      );
    }
    if (typeof value === 'object' && value !== null) {
      const out: Record<string, JsonValue> = {};
      for (const [k, v] of Object.entries(value)) {
        if (!(answer && this.omit.has(k))) out[k] = this.json(v, learn, k, answer, sorted);
      }
      return out;
    }
    return value;
  }

  /**
   * An unordered list in a fixed order, sorted while its values are still raw: ids are numbered
   * in the order they are met, so sorting the normalized items would number them in the service's
   * order. Each item's sort key is the item normalized on its own, by a fresh normalizer that gives
   * every id and hex value a placeholder, so the key does not depend on the service's random
   * values or on the other items. Items that differ only in those values keep the service's order.
   */
  private ordered(items: JsonValue[], sorted: Set<string>, key?: string): JsonValue[] {
    const keyed = items.map((item) => {
      const scratch = new Normalizer(this.rules, this.live);
      const masked =
        key !== undefined &&
        this.idKeys.has(key) &&
        (typeof item === 'string' || typeof item === 'number')
          ? scratch.id(item, true)
          : scratch.json(item, this.idKeys, undefined, true, sorted);
      return { item, sortKey: JSON.stringify(masked) };
    });
    // Code-unit order, not localeCompare: the same on every machine whatever its locale.
    keyed.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    return keyed.map((k) => k.item);
  }

  /** A string with the live values, timestamps, hex ids and addresses replaced. */
  text(s: string): string {
    const stamp = fixedTimestamp(s);
    if (stamp !== null) return stamp;
    let out = s;
    if (this.live.apiKey !== '') {
      out = out.replace(new RegExp(escapeRe(this.live.apiKey), 'g'), PLACEHOLDER.apiKey);
    }
    out = out.replace(new RegExp(escapeRe(this.base), 'g'), PLACEHOLDER.base);
    const host = hostOf(this.base);
    if (host !== null) out = out.replace(new RegExp(escapeRe(host), 'g'), PLACEHOLDER.host);
    if (this.live.version !== '') {
      out = out.replace(new RegExp(escapeRe(this.live.version), 'g'), PLACEHOLDER.version);
    }
    out = out.replace(GUID, (g) => (keep(g) ? g : this.hexFor(g)));
    out = out.replace(LONG_HEX, (h) => (keep(h) ? h : this.hexFor(h)));
    out = out.replace(IPV4, (ip, ...octets: string[]) => {
      if (octets.slice(0, 4).some((o) => Number(o) > 255)) return ip;
      if (KEPT_IPS.has(ip) || DOC_IP.test(ip)) return ip;
      let mapped = this.ips.get(ip);
      if (mapped === undefined) {
        mapped = `192.0.2.${10 + this.ips.size}`;
        this.ips.set(ip, mapped);
      }
      return mapped;
    });
    return out;
  }

  private hexFor(value: string): string {
    const key = value.toLowerCase();
    let mapped = this.hex.get(key);
    if (mapped === undefined) {
      const n = String(this.hex.size + 1);
      const digits = value.replace(/-/g, '').length;
      const flat = n.padStart(digits, '0');
      mapped = value.includes('-')
        ? `${flat.slice(0, 8)}-${flat.slice(8, 12)}-${flat.slice(12, 16)}-${flat.slice(16, 20)}-${flat.slice(20)}`
        : flat;
      this.hex.set(key, mapped);
    }
    return value === value.toUpperCase() ? mapped.toUpperCase() : mapped;
  }
}

function parseJson(text: string): JsonValue | undefined {
  if (text.trim() === '') return undefined;
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}

function hostOf(base: string): string | null {
  try {
    return new URL(base).host;
  } catch {
    return null;
  }
}

function volatileOf(value: JsonValue): JsonValue {
  if (typeof value === 'string') return PLACEHOLDER.volatile;
  if (typeof value === 'number') return 0;
  if (typeof value === 'boolean') return false;
  if (Array.isArray(value)) return [];
  return null;
}

/** Puts the replay's own values back where a fixture has placeholders. */
export function restore(value: JsonValue, live: LiveValues): JsonValue {
  if (typeof value === 'string') {
    return value
      .replaceAll(PLACEHOLDER.apiKey, live.apiKey)
      .replaceAll(PLACEHOLDER.base, stripTrailingSlashes(live.baseUrl))
      .replaceAll(PLACEHOLDER.host, hostOf(live.baseUrl) ?? '')
      .replaceAll(PLACEHOLDER.version, live.version);
  }
  if (Array.isArray(value)) return value.map((v) => restore(v, live));
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) out[k] = restore(v, live);
    return out;
  }
  return value;
}
