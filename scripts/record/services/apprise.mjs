// Starts an Apprise API server with one saved configuration and hands its address and that
// configuration's key to the recorder (the key is what a user keeps secret; it stands in for an
// API key).
//
// Apprise delivers to other services, so the recording needs one it can reach: an ntfy server on
// a network of their own, as the host "sink", with every topic open. Nothing leaves that network.
// The saved configuration holds two of its topics, one tagged "jobs".
import { randomBytes } from 'node:crypto';
import { baseUrl, docker, http, imageRef, network, remove, run, waitFor } from '../docker.mjs';

const PORT = 8000;

/** The delivery target, pinned like the services: ntfy 2.38.3. */
const SINK = imageRef('binwiederhier/ntfy', {
  tag: 'v2.38.3',
  digest: 'sha256:874299b207a9815e7a0cf551b3a094241db7604fa2d274bbd86f569154b6ea51',
});

/** Apprise URLs for the cases: one that is delivered, one Apprise cannot deliver to. */
export const TARGETS = {
  delivered: 'ntfy://sink:80/transcoda-sink',
  refused: 'json://sink:9/nothing-listens-here',
};

export const CONFIG = `${TARGETS.delivered}\njobs=ntfy://sink:80/transcoda-jobs\n`;

/** Starts Apprise API from `pin`; returns `{ url, apiKey, stop }`. `apiKey` is the config key. */
export async function start({ image, pin, name }) {
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  await docker('pull', '-q', SINK);
  const sink = `${name}-sink`;
  // An interrupted recording can leave both containers behind, and a network with a container
  // still on it cannot be removed and created again.
  await remove(name);
  await remove(sink);
  const net = await network(`${name}-net`);
  const stop = async () => {
    await remove(name);
    await remove(sink);
    await net.remove();
  };
  try {
    await run({
      name: sink,
      image: SINK,
      hostname: 'sink',
      network: net.name,
      env: { NTFY_BASE_URL: 'http://sink' },
      args: ['serve'],
    });
    await run({ name, image: ref, hostname: 'apprise', port: PORT, network: net.name });
    const url = await baseUrl(name, PORT);
    await waitFor('Apprise to start', async () => {
      const res = await fetch(`${url}/status`, {
        headers: { Accept: 'text/plain' },
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok ? true : undefined;
    });
    const apiKey = `transcoda-${randomBytes(8).toString('hex')}`;
    await http(`${url}/add/${apiKey}`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: { config: CONFIG, format: 'text' },
    });
    const saved = await http(`${url}/json/urls/${apiKey}`, {
      headers: { Accept: 'application/json' },
    });
    if (saved?.urls?.length !== 2) throw new Error('Apprise did not save the configuration');
    return { url, apiKey, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}
