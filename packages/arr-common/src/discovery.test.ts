import { runDiscoveryMatch } from '@transcoda/sdk/testing';
import { describe, expect, it } from 'vitest';
import { arrDiscovery } from './index.ts';

const LOGIN = (product: string) =>
  `<!doctype html><html><head><title>Login - ${product}</title></head><body></body></html>`;
const answers = (product: string, name = product) => ({
  '/ping': { body: { status: 'OK' } },
  '/login': { body: LOGIN(product) },
  '/Content/manifest.json': { body: { name, short_name: name, start_url: '/' } },
});

describe('arrDiscovery', () => {
  it('finds Sonarr by its ping and login page, named by its instance name', () => {
    expect(runDiscoveryMatch(arrDiscovery('Sonarr', 8989), answers('Sonarr', 'Upstairs'))).toEqual({
      match: true,
      version: null,
      name: 'Upstairs',
    });
  });

  it('tells Sonarr from Radarr by the login page', () => {
    expect(runDiscoveryMatch(arrDiscovery('Sonarr', 8989), answers('Radarr')).match).toBe(false);
    expect(runDiscoveryMatch(arrDiscovery('Radarr', 7878), answers('Radarr')).match).toBe(true);
  });

  it('is not fooled by any service that answers /ping', () => {
    const spec = arrDiscovery('Sonarr', 8989);
    expect(runDiscoveryMatch(spec, { '/ping': { body: { status: 'OK' } } }).match).toBe(false);
    expect(
      runDiscoveryMatch(spec, { ...answers('Sonarr'), '/ping': { status: 401, body: '' } }).match,
    ).toBe(false);
  });

  it('still matches without the web manifest, only unnamed', () => {
    const { '/Content/manifest.json': _, ...rest } = answers('Sonarr');
    expect(runDiscoveryMatch(arrDiscovery('Sonarr', 8989), rest)).toEqual({
      match: true,
      version: null,
      name: null,
    });
  });

  it('reads no version and never asks for a page that can hold the API key', () => {
    const spec = arrDiscovery('Radarr', 7878);
    expect(spec.version).toBeUndefined();
    expect(spec.probes.map((p) => p.path)).toEqual(['/ping', '/login', '/Content/manifest.json']);
    expect(spec.probes.some((p) => /initialize|\/api\//i.test(p.path))).toBe(false);
    expect(spec).toMatchObject({ hostnames: ['radarr'], ports: [7878] });
  });
});
