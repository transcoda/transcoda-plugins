// The `pr-gate` commit status on a pull request's head commit. Two rules:
// 1. A change to a high-risk path (RISKY below: CI, the release, signing and catalog scripts, the
//    blocklist, dependencies, tool and agent configs) needs the `risk-approved` label, added by a
//    maintainer after the head commit was pushed to this pull request. Every push (and a reopen or
//    a new base) removes the label, so an approved change cannot be changed afterwards.
// 2. An external pull request (from a fork, or by anyone but OWNER) needs OWNER's approving review
//    on its current head commit, and CodeRabbit's review of that commit with none of CodeRabbit's
//    review threads left unresolved (CodeRabbit cannot approve here: its auto-approval is a paid
//    feature, and it reads its config from the fork's branch). A later push makes both stale.
//    Renovate's own pull requests (the renovate[bot] app, on a branch of this repository) and the release
//    workflow's release-notes pull requests (github-actions[bot] on a release-notes/ branch of this
//    repository) need only OWNER's.
// Runs from main's copy only (pull_request_target, workflow_run, workflow_dispatch on main), reads
// the pull request through the API and never checks out or runs its code. Rules and setup:
// docs/maintaining.md, "The pr-gate check".
// Core runs the same gate (its scripts/pr-gate.ts) with its own RISKY list.
// Exports the decision and its inputs for tests; the CLI runs only when executed directly.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const OWNER = 'jhadenfeldt';
export const LABEL = 'risk-approved';
export const CONTEXT = 'pr-gate';
export const CODERABBIT = 'coderabbitai[bot]';
/** CodeRabbit's login in GraphQL, which leaves out the `[bot]` suffix. */
const CODERABBIT_GRAPHQL = 'coderabbitai';
/** pr-gate.yml: its runs, named by its `run-name`, record when each push reached a pull request. */
export const WORKFLOW = 'pr-gate.yml';
export const RENOVATE = 'renovate[bot]';
const ACTIONS_BOT = 'github-actions[bot]';
const MAINTAINER_PERMISSIONS = ['admin', 'maintain', 'write'];

/** Paths whose change needs the label: what runs in CI or ships in a release beyond the app code. */
export const RISKY = [
  /^\.github\//,
  /^scripts\//,
  /^catalog\//,
  /(^|\/)package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^pnpm-workspace\.yaml$/,
  /(^|\/)\.npmrc$/,
  /^\.node-version$/,
  /^renovate\.json$/,
  /^\.coderabbit\.ya?ml$/,
  // Tool configs that run as code (tsdown, vitest) or steer one; plugins/*/tsdown.config.ts too.
  /(^|\/)[^/]+\.config\.[^/]+$/,
  // What coding agents and editors read and run: instructions, settings, MCP servers, tasks.
  /(^|\/)(AGENTS|CLAUDE)\.md$/,
  /(^|\/)\.(claude|vscode|cursor|devcontainer)\//,
  /(^|\/)\.mcp\.json$/,
  // Git attributes (filters, diff and merge drivers) and submodules (code from elsewhere).
  /(^|\/)\.git(attributes|modules)$/,
];

/** The changed paths (a rename counts with both names) that match RISKY. */
export function riskyPaths(files) {
  const paths = files.flatMap((f) =>
    f.previous_filename ? [f.filename, f.previous_filename] : [f.filename],
  );
  return [...new Set(paths.filter((p) => RISKY.some((re) => re.test(p))))];
}

/**
 * Who opened the pull request. `owner`: OWNER (login exactly OWNER and a User account), from any
 * head, a fork included: the owner can't approve their own pull request, and their own work needs
 * no outside review. `renovate`: the Renovate app (login exactly RENOVATE and a Bot account), from
 * a branch of this repository.
 * `release-notes`: the pull request release.yml's remove-notes job opens (ACTIONS_BOT, a Bot
 * account, from a `release-notes/` branch of this repository). Anything else, a fork, a
 * look-alike name or another branch included, is `external`.
 */
export function authorOf(pr, repository) {
  if (pr.user?.login === OWNER && pr.user.type === 'User') return 'owner';
  if (pr.head.repo?.full_name !== repository) return 'external';
  if (pr.user?.login === RENOVATE && pr.user.type === 'Bot') return 'renovate';
  if (
    pr.user?.login === ACTIONS_BOT &&
    pr.user.type === 'Bot' &&
    typeof pr.head.ref === 'string' &&
    pr.head.ref.startsWith('release-notes/')
  ) {
    return 'release-notes';
  }
  return 'external';
}

/** The last time the label was added, and by whom; null when the label is not on the pull request now. */
export function labelAdded(pr, events) {
  if (!pr.labels.some((l) => l.name === LABEL)) return null;
  const added = events
    .filter((e) => e.event === 'labeled' && e.label?.name === LABEL)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .at(-1);
  if (!added) return null;
  return { at: added.created_at, by: added.actor?.login ?? '', bot: added.actor?.type !== 'User' };
}

/**
 * Whether a push run should remove the label: only when the label was added no later than the push
 * that started the run. A run that starts late (behind other runs) must not remove a label a
 * maintainer added after a newer push.
 */
export function labelPredatesPush(added, pushedAt) {
  return added !== null && Date.parse(added.at) <= Date.parse(pushedAt);
}

/**
 * The run titles pr-gate.yml's `run-name` gives the events that change what the pull request
 * would merge: `PR gate #<number> <opened|reopened|synchronize|base>`.
 */
export const PUSH_TITLE = /^PR gate #([1-9]\d*) (opened|reopened|synchronize|base)$/;

/**
 * When the head commit reached this pull request: the start of the newest pr-gate run for a push
 * (or an open, reopen or new base) of this pull request. GitHub creates the run, with its time and
 * commit, when the event happens, and only main's copy of the workflow names it. Null when the
 * newest such run is for another commit (a push whose run is not listed yet) or there is none:
 * the caller then takes now, so no earlier label counts.
 */
export function headSeenAt(runs, pr) {
  const newest = runs
    .filter(
      (r) =>
        r.event === 'pull_request_target' &&
        r.head_repository?.full_name === pr.head.repo?.full_name &&
        Number(PUSH_TITLE.exec(r.display_title)?.[1]) === pr.number,
    )
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .at(-1);
  return newest?.head_sha === pr.head.sha ? newest.created_at : null;
}

/** Whether `login`'s latest approve, request-changes or dismissal on the head commit is an approval. */
export function approvedOnHead(reviews, headSha, login) {
  const verdicts = reviews
    .filter(
      (r) =>
        r.user?.login === login &&
        r.commit_id === headSha &&
        ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state),
    )
    .sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? ''));
  return verdicts.at(-1)?.state === 'APPROVED';
}

/**
 * CodeRabbit's review of the head commit: `none` when it has not reviewed that commit, `changes`
 * when its latest review there requests changes, `reviewed` otherwise (commented or approved).
 */
export function coderabbitOnHead(reviews, headSha) {
  const latest = reviews
    .filter(
      (r) =>
        r.user?.login === CODERABBIT &&
        r.commit_id === headSha &&
        ['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED'].includes(r.state),
    )
    .sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? ''))
    .at(-1);
  if (!latest) return 'none';
  return latest.state === 'CHANGES_REQUESTED' ? 'changes' : 'reviewed';
}

/** CodeRabbit's unresolved review threads: started by CodeRabbit, outdated ones included. */
export function unresolvedCodeRabbitThreads(threads) {
  return threads.filter((t) => {
    const login = t.comments.nodes[0]?.author?.login;
    return !t.isResolved && (login === CODERABBIT_GRAPHQL || login === CODERABBIT);
  }).length;
}

/**
 * The verdict from the facts: `risky` (high-risk paths changed), `truncated` (the file list was cut
 * short, so assume one), `label` (null, or `{ at, by, maintainer }`), `headSeenAt` (when the head
 * commit was pushed to this pull request), `author` (`owner`, `renovate`, `release-notes` or
 * `external`), `coderabbit` (`{ review, unresolved }`) and `ownerApproved` (on the head).
 */
export function decide(f) {
  const problems = [];
  if (f.risky.length > 0 || f.truncated) {
    const what = f.truncated
      ? 'too many files to check'
      : `changes ${f.risky[0]}${f.risky.length > 1 ? ` and ${f.risky.length - 1} more` : ''}`;
    if (!f.label) problems.push(`${what}: needs the ${LABEL} label`);
    else if (!f.label.maintainer)
      problems.push(`${LABEL} was added by ${f.label.by}, not a maintainer`);
    else if (Date.parse(f.label.at) <= Date.parse(f.headSeenAt))
      problems.push(`${LABEL} predates the last push: add it again`);
  }
  if (f.author === 'external') {
    const { review, unresolved } = f.coderabbit;
    const needs = [
      review === 'none' ? 'CodeRabbit to review' : '',
      f.ownerApproved ? '' : `${OWNER} to approve`,
    ].filter(Boolean);
    const missing = [
      needs.length > 0 ? `needs ${needs.join(' and ')} the head commit` : '',
      review === 'changes' ? 'CodeRabbit requests changes on the head commit' : '',
      unresolved > 0
        ? `CodeRabbit has ${unresolved} unresolved thread${unresolved === 1 ? '' : 's'}`
        : '',
    ].filter(Boolean);
    if (missing.length > 0) problems.push(`external: ${missing.join(', ')}`);
  }
  if (f.author === 'renovate' && !f.ownerApproved) {
    problems.push(`Renovate: needs ${OWNER} to approve the head commit`);
  }
  if (f.author === 'release-notes' && !f.ownerApproved) {
    problems.push(`release notes: needs ${OWNER} to approve the head commit`);
  }
  if (problems.length === 0) {
    const notes = [
      f.risky.length > 0 || f.truncated ? `${LABEL} by ${f.label?.by}` : 'no high-risk paths',
    ];
    if (f.author === 'external') notes.push(`CodeRabbit reviewed, ${OWNER} approved`);
    if (f.author === 'renovate' || f.author === 'release-notes') notes.push(`${OWNER} approved`);
    return { state: 'success', description: notes.join('; ') };
  }
  const text = problems.join('; ');
  return { state: 'failure', description: text.length > 140 ? `${text.slice(0, 139)}…` : text };
}

// ---- The API and the CLI ----

function api(token) {
  return (path, init = {}) => {
    // The token only ever goes to the API: a next-page link must point there too.
    const url = path.startsWith('/') ? `https://api.github.com${path}` : path;
    if (!url.startsWith('https://api.github.com/')) throw new Error(`refusing to call ${url}`);
    return fetch(url, {
      method: init.method ?? 'GET',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'transcoda-pr-gate',
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  };
}

async function json(call, path) {
  const res = await call(path);
  if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${await res.text()}`);
  return await res.json();
}

async function all(call, path) {
  const out = [];
  let next = `${path}${path.includes('?') ? '&' : '?'}per_page=100`;
  while (next) {
    const res = await call(next);
    if (!res.ok) throw new Error(`GET ${next}: ${res.status} ${await res.text()}`);
    out.push(...(await res.json()));
    next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
  }
  return out;
}

/** Every page of a workflow-runs listing (the runs sit under `workflow_runs`). */
async function allRuns(call, path) {
  const out = [];
  let next = `${path}&per_page=100`;
  while (next) {
    const res = await call(next);
    if (!res.ok) throw new Error(`GET ${next}: ${res.status} ${await res.text()}`);
    out.push(...(await res.json()).workflow_runs);
    next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
  }
  return out;
}

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved isOutdated comments(first: 1) { nodes { author { login } } } }
      }
    }
  }
}`;

/** Every review thread on the pull request, through GraphQL (REST does not show resolution). */
async function reviewThreads(call, repo, number) {
  const [owner, name] = repo.split('/');
  const out = [];
  let after = null;
  do {
    const res = await call('/graphql', {
      method: 'POST',
      body: { query: THREADS_QUERY, variables: { owner, name, number, after } },
    });
    if (!res.ok) throw new Error(`review threads: ${res.status} ${await res.text()}`);
    const body = await res.json();
    const page = body.data?.repository?.pullRequest?.reviewThreads;
    if (body.errors || !page) throw new Error(`review threads: ${JSON.stringify(body.errors)}`);
    out.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return out;
}

async function maintainer(call, repo, login) {
  const res = await call(`/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`);
  if (!res.ok) return false;
  const body = await res.json();
  return MAINTAINER_PERMISSIONS.includes(body.permission ?? '');
}

/**
 * After a push (or an open, reopen or new base): removes the label when it was added no later
 * than the push that started this run (`runId`, created by GitHub when the event happened).
 */
async function invalidate(call, repo, number, runId) {
  const [pr, events, run] = await Promise.all([
    json(call, `/repos/${repo}/pulls/${number}`),
    all(call, `/repos/${repo}/issues/${number}/events`),
    json(call, `/repos/${repo}/actions/runs/${encodeURIComponent(runId)}`),
  ]);
  const added = labelAdded(pr, events);
  if (!added) return;
  if (!labelPredatesPush(added, run.created_at)) {
    console.log(
      `#${number}: kept ${LABEL}, added at ${added.at}, after this push (${run.created_at})`,
    );
    return;
  }
  const res = await call(`/repos/${repo}/issues/${number}/labels/${LABEL}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404)
    throw new Error(`removing ${LABEL}: ${res.status} ${await res.text()}`);
  if (res.ok) console.log(`#${number}: removed ${LABEL} after a push`);
}

async function postStatus(call, repo, sha, verdict) {
  const res = await call(`/repos/${repo}/statuses/${sha}`, {
    method: 'POST',
    body: { state: verdict.state, context: CONTEXT, description: verdict.description },
  });
  if (!res.ok) throw new Error(`posting the status: ${res.status} ${await res.text()}`);
}

/**
 * Evaluates one pull request and posts the status on its head commit. It first marks the status
 * pending, so an evaluation that fails half-way leaves a blocking status, never an earlier success.
 */
async function gate(call, repo, number) {
  // An evaluation started by a review queues by head commit, not by pull request, so it can run
  // beside one started by the pull request and post after it. After posting, each reads the pull
  // request again: if its head, base, labels or reviews moved while it worked, it evaluates again,
  // so the last status posted is never from older inputs.
  for (let round = 1; ; round++) {
    const seen = await evaluateOnce(call, repo, number);
    if (seen === undefined) return;
    const [pr, reviews] = await Promise.all([
      json(call, `/repos/${repo}/pulls/${number}`),
      all(call, `/repos/${repo}/pulls/${number}/reviews`),
    ]);
    if (pr.state !== 'open' || inputsKey(pr, reviews) === seen) return;
    if (round === 3) {
      // Never leave a verdict from older inputs: block until the next event evaluates again.
      await postStatus(call, repo, pr.head.sha, {
        state: 'failure',
        description: 'the pull request kept changing while it was evaluated; run pr-gate again',
      });
      throw new Error(`#${number} kept changing while it was evaluated`);
    }
    console.log(`#${number} changed while it was evaluated; evaluating again`);
  }
}

/**
 * What a verdict was read from, apart from the files (a push changes the head) and the review
 * threads: two evaluations with the same key read the same pull request.
 */
export function inputsKey(pr, reviews) {
  return JSON.stringify([
    pr.head.sha,
    pr.base?.ref ?? null,
    pr.labels.map((l) => l.name).sort(),
    reviews.map((r) => [r.id ?? null, r.state, r.commit_id]),
  ]);
}

/** One evaluation; returns the key of the inputs it read, or nothing for a closed pull request. */
async function evaluateOnce(call, repo, number) {
  const pr = await json(call, `/repos/${repo}/pulls/${number}`);
  if (pr.state !== 'open') {
    console.log(`#${number} is ${pr.state}; nothing to do`);
    return undefined;
  }
  const sha = pr.head.sha;
  await postStatus(call, repo, sha, { state: 'pending', description: 'evaluating' });
  // The pull request's own pr-gate runs: on its head branch, since it was opened.
  const runsQuery = new URLSearchParams({ event: 'pull_request_target' });
  if (pr.head.ref) runsQuery.set('branch', pr.head.ref);
  if (pr.created_at) runsQuery.set('created', `>=${pr.created_at}`);
  const [files, events, reviews, runs] = await Promise.all([
    all(call, `/repos/${repo}/pulls/${number}/files`),
    all(call, `/repos/${repo}/issues/${number}/events`),
    all(call, `/repos/${repo}/pulls/${number}/reviews`),
    allRuns(call, `/repos/${repo}/actions/workflows/${WORKFLOW}/runs?${runsQuery}`),
  ]);
  const added = labelAdded(pr, events);
  const author = authorOf(pr, repo);
  // Only an external pull request needs CodeRabbit; its threads cost a GraphQL call per 100.
  const threads = author === 'external' ? await reviewThreads(call, repo, number) : [];
  const facts = {
    risky: riskyPaths(files),
    truncated: files.length < pr.changed_files,
    label: added && {
      at: added.at,
      by: added.by,
      maintainer: !added.bot && (await maintainer(call, repo, added.by)),
    },
    headSeenAt: headSeenAt(runs, pr) ?? new Date().toISOString(),
    author,
    coderabbit: {
      review: coderabbitOnHead(reviews, sha),
      unresolved: unresolvedCodeRabbitThreads(threads),
    },
    ownerApproved: approvedOnHead(reviews, sha, OWNER),
  };
  const verdict = decide(facts);
  console.log(`#${number} at ${sha}: ${verdict.state}: ${verdict.description}`);
  console.log(JSON.stringify(facts));
  await postStatus(call, repo, sha, verdict);
  return inputsKey(pr, reviews);
}

/**
 * Which pull requests to evaluate, from the event. The payload is only a hint: a number must be a
 * positive integer, a commit 40 hex digits, and the pull request itself is always read from the API.
 */
export function targets(eventName, payload, input) {
  const num = (v) => {
    const n = typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v) ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1)
      throw new Error('no valid pull request number');
    return n;
  };
  if (eventName === 'pull_request_target') {
    const pr = payload.pull_request;
    const action = payload.action;
    const changes = payload.changes;
    // A push, an open, a reopen (the branch may have moved while it was closed) or a new base:
    // the same list as the `invalidate` job's condition in pr-gate.yml.
    const pushed =
      action === 'opened' ||
      action === 'synchronize' ||
      action === 'reopened' ||
      (action === 'edited' && changes?.base !== undefined);
    return { numbers: [num(pr?.number)], removeLabel: pushed };
  }
  if (eventName === 'workflow_run') {
    const run = payload.workflow_run;
    const sha = run?.head_sha;
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha))
      throw new Error('no valid head commit');
    return { headSha: sha, removeLabel: false };
  }
  if (eventName === 'workflow_dispatch') return { numbers: [num(input)], removeLabel: false };
  throw new Error(`unexpected event ${eventName}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {
    GITHUB_TOKEN,
    GITHUB_REPOSITORY,
    GITHUB_EVENT_NAME,
    GITHUB_EVENT_PATH,
    GITHUB_RUN_ID,
    PR_NUMBER,
    GATE_STEP,
  } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY || !GITHUB_EVENT_NAME || !GITHUB_EVENT_PATH) {
    throw new Error(
      'run in GitHub Actions: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_NAME and GITHUB_EVENT_PATH',
    );
  }
  const call = api(GITHUB_TOKEN);
  const payload = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
  const t = targets(GITHUB_EVENT_NAME, payload, PR_NUMBER);
  let numbers = t.numbers ?? [];
  if (t.headSha) {
    // A review changed: every open pull request whose head is that commit, as the API lists them.
    const open = await all(call, `/repos/${GITHUB_REPOSITORY}/pulls?state=open`);
    numbers = open.filter((p) => p.head.sha === t.headSha).map((p) => p.number);
    if (numbers.length === 0) console.log(`no open pull request has head ${t.headSha}`);
  }
  // Two steps, two jobs in pr-gate.yml: `invalidate` (push runs only, never queued behind
  // anything) and `evaluate` (one at a time per pull request).
  if (GATE_STEP === 'invalidate') {
    if (!t.removeLabel || !GITHUB_RUN_ID) throw new Error('invalidate runs only for a push event');
    for (const n of numbers) await invalidate(call, GITHUB_REPOSITORY, n, GITHUB_RUN_ID);
  } else {
    for (const n of numbers) await gate(call, GITHUB_REPOSITORY, n);
  }
}
