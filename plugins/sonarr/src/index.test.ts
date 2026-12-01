import { pluginManifest } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import plugin, { rescan } from './index.ts';

describe('sonarr plugin manifest', () => {
  it('lists its nodes, integration and node versions', () => {
    const m = pluginManifest(plugin);
    expect(m).toMatchObject({
      name: 'sonarr',
      version: '1.4.0',
      sdk: '^1.6',
      nodes: ['sonarr:original-language', 'sonarr:rescan', 'sonarr:replace-damaged'],
      integration: 'sonarr',
      triggers: ['import'],
      hooks: [],
    });
    expect(m.nodeVersions).toEqual([
      { type: 'sonarr:original-language', version: 1, migrations: [] },
      {
        type: 'sonarr:rescan',
        version: 2,
        migrations: [{ from: 1, to: 2, risk: 'safe' }],
      },
      { type: 'sonarr:replace-damaged', version: 1, migrations: [] },
    ]);
  });

  it('rescan has Listed and Not listed outputs, Listed first, and v1 settings migrate as they are', () => {
    // Listed first: a host that gets no output takes it on success, as before.
    expect(rescan.outputs.map((o) => [o.id, o.label, o.type])).toEqual([
      ['listed', 'Listed', 'file'],
      ['missing', 'Not listed', 'file'],
    ]);
    const settings = { timeoutSeconds: 120 };
    expect(rescan.migrations?.[0]?.migrate(settings)).toEqual(settings);
  });
});
