import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FinishRunContext, PluginFetchResponse } from '@transcoda/sdk';
import { fakeHookContext, type fakePluginContext } from '@transcoda/sdk/testing';

type JsonValue = PluginFetchResponse['body'];

export function embyFixture(
  name: 'system-info' | 'system-info-public' | 'virtual-folders',
): JsonValue {
  const path = fileURLToPath(new URL(`../../../test/fixtures/emby/${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as JsonValue;
}

export const URL_SETTING = 'http://emby:8096';
/** Emby serves its API under /emby. */
export const BASE = `${URL_SETTING}/emby`;
export const KEY = 'SENTINEL-SECRET-4e1c';
export const AUTH = { header: { name: 'X-Emby-Token', value: KEY } };
export const settings: Record<string, JsonValue> = {
  url: URL_SETTING,
  apiKey: KEY,
  pathMappings: [],
  allowInsecureTls: false,
};

/** The context a finish step's run gets after a replace from `originalPath` to `newPath`. */
export function runCtx(
  plugin: ReturnType<typeof fakePluginContext>,
  paths: { originalPath: string; newPath: string },
): FinishRunContext {
  return {
    ...fakeHookContext({ plugin }),
    ...paths,
    replacedTo: 'recycle',
    beforeBytes: 10,
    afterBytes: 8,
    outcome: 'replaced',
    containerChanged: false,
    problemsSoFar: [],
    jobUrl: null,
    workflowName: 'Test workflow',
  };
}
