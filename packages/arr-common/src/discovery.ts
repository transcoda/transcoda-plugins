import type { IntegrationDiscovery } from '@transcoda/sdk';
import type { ArrProduct } from './client.ts';

/**
 * How core finds Sonarr or Radarr on the network (SDK 1.7.0): its Docker name and default port,
 * the anonymous `/ping` (`{"status":"OK"}`), then the anonymous login page's title, which tells
 * Sonarr from Radarr. The name comes from the anonymous web manifest (the instance name). There
 * is no version: every page that has one needs the API key. Never a page that can hold the key.
 */
export function arrDiscovery(product: ArrProduct, port: number): IntegrationDiscovery {
  return {
    setting: 'url',
    hostnames: [product.toLowerCase()],
    ports: [port],
    probes: [
      { path: '/ping', json: [{ field: 'status', equals: 'OK' }] },
      { path: '/login', bodyIncludes: `<title>Login - ${product}</title>` },
      { path: '/Content/manifest.json', read: true },
    ],
    name: { probe: 2, field: 'name' },
  };
}
