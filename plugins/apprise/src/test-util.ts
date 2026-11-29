import { FetchTimeout, type HookJob, type PluginFetchResponse } from '@transcoda/sdk';
import {
  type FakePluginContext,
  fakeHookContext,
  fakePluginContext,
  type ScriptedResponse,
} from '@transcoda/sdk/testing';

type JsonValue = PluginFetchResponse['body'];

export const SENTINEL = 'SENTINEL-SECRET-9f3a';
export const SERVER = 'http://apprise.example:8000';
/** Invented Apprise URLs: two services, one carrying the sentinel as its token. */
export const URLS = `tgram://123456:${SENTINEL}/42, json://hooks.example/notify`;
export const KEY = 'media-alerts';

export function runContext(
  plugin: FakePluginContext,
  over: Partial<{
    problemsSoFar: string[];
    jobUrl: string | null;
    workflowName: string;
    newPath: string;
    outcome: 'replaced' | 'moved' | 'copied' | 'waiting' | 'kept';
    approval: { expiresAt: string; reminder: boolean } | null;
  }> = {},
) {
  return {
    ...fakeHookContext({ plugin }),
    originalPath: '/data/shows/Example Show/S01E01.mkv',
    newPath: '/data/shows/Example Show/S01E01.mkv',
    replacedTo: 'recycle' as 'recycle' | null,
    beforeBytes: 1_200_000_000,
    afterBytes: 900_000_000,
    outcome: 'replaced' as 'replaced' | 'moved' | 'copied' | 'waiting' | 'kept',
    containerChanged: false,
    problemsSoFar: [] as string[],
    jobUrl: null as string | null,
    // Empty = no name (an older core): the plugin falls back to "job".
    workflowName: '',
    ...over,
  };
}

/** The fake Apprise API's answer to a stateless notify. */
export const stateless = (status = 200, body: JsonValue = 'Notification(s) sent.') => ({
  match: { url: `${SERVER}/notify/`, method: 'POST' },
  status,
  body,
});

/** The fake Apprise API's answer to a notify through the saved configuration `KEY`. */
export const stateful = (status = 200, body: JsonValue = 'Notification(s) sent.') => ({
  match: { url: `${SERVER}/notify/${KEY}`, method: 'POST' },
  status,
  body,
});

export const statusOk = (status = 200, body: JsonValue = 'OK'): ScriptedResponse => ({
  match: { url: `${SERVER}/status`, method: 'GET' },
  status,
  body,
});

export const jsonUrls = (status = 200, body: JsonValue = null): ScriptedResponse => ({
  match: { url: `${SERVER}/json/urls/${KEY}?privacy=1`, method: 'GET' },
  status,
  body,
});

type Settings = Record<string, string | boolean | number>;

/** Stateless (Apprise URLs) by default; pass `{ urls: '', configKey: KEY }` for a saved configuration. */
export function ctxWith(settings: Settings = {}, responses: ScriptedResponse[] = [stateless()]) {
  return fakePluginContext({ settings: { url: SERVER, urls: URLS, ...settings }, responses });
}

export const withKey: Settings = { urls: '', configKey: KEY };

export const job: HookJob = {
  id: 'j1',
  runId: 'r1',
  workflowId: 'w1',
  workflowName: 'Shrink',
  workflowVersion: 1,
  path: '/data/shows/Example Show/S01E01.mkv',
  outcome: 'failed',
  reason: 'ffmpeg exited 1',
  beforeBytes: null,
  afterBytes: null,
  replacedTo: null,
  problems: [],
  dryRun: false,
  jobUrl: 'https://transcoda.example/jobs/j1',
};

/** A context whose fetch always throws `error` (a timeout unless given). */
export function throwing(settings: Settings = {}, error: Error = new FetchTimeout('timed out')) {
  const ctx = ctxWith(settings, []);
  ctx.fetch = async (input) => {
    ctx.calls.push(input);
    throw error;
  };
  return ctx;
}

/** The JSON body of the n-th recorded call. */
export function bodyOf(
  ctx: FakePluginContext,
  n = 0,
): Record<string, unknown> & { body: string; title: string; type: string } {
  const body = ctx.calls[n]?.body;
  if (body === null || typeof body !== 'object') throw new Error(`call ${n} has no JSON body`);
  return body as never;
}
