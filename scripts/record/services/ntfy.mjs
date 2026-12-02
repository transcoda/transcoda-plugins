// Starts an ntfy server with access control on and hands its address and an access token it
// generated to the recorder.
//
// The topics: nobody may read or write a topic by default. "transcoda-jobs" is open only to the
// user "recorder", whose token is the one handed out; "transcoda-open" anyone may publish to.
// Nothing is forwarded anywhere: no upstream server, no web push, no mail.
import { baseUrl, docker, http, imageRef, remove, run, waitFor } from '../docker.mjs';

const PORT = 80;

export const TOPICS = { protected: 'transcoda-jobs', open: 'transcoda-open' };

const exec = (name, ...args) =>
  docker('exec', '-e', 'NTFY_PASSWORD=recorder-password', name, ...args);

/** Starts ntfy from `pin`; returns `{ url, apiKey, stop }`. `apiKey` is the access token. */
export async function start({ image, pin, name }) {
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  await run({
    name,
    image: ref,
    hostname: 'ntfy',
    port: PORT,
    env: {
      NTFY_BASE_URL: 'http://ntfy',
      NTFY_AUTH_FILE: '/tmp/ntfy-auth.db',
      NTFY_AUTH_DEFAULT_ACCESS: 'deny-all',
      NTFY_CACHE_FILE: '/tmp/ntfy-cache.db',
    },
    args: ['serve'],
  });
  try {
    const url = await baseUrl(name, PORT);
    await waitFor('ntfy to start', async () =>
      (await http(`${url}/v1/health`))?.healthy === true ? true : undefined,
    );
    await exec(name, 'ntfy', 'user', 'add', 'recorder');
    await exec(name, 'ntfy', 'access', 'recorder', TOPICS.protected, 'read-write');
    await exec(name, 'ntfy', 'access', 'everyone', TOPICS.open, 'write-only');
    const out = await exec(name, 'ntfy', 'token', 'add', 'recorder');
    const apiKey = /\b(tk_[A-Za-z0-9]+)\b/.exec(out)?.[1];
    if (!apiKey) throw new Error('ntfy created no access token');
    return { url, apiKey, stop: () => remove(name) };
  } catch (e) {
    await remove(name);
    throw e;
  }
}
