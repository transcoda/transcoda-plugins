import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  approvedOnHead,
  authorOf,
  CODERABBIT,
  coderabbitOnHead,
  decide,
  headSeenAt,
  inputsKey,
  LABEL,
  labelAdded,
  labelPredatesPush,
  OWNER,
  PUSH_TITLE,
  RENOVATE,
  riskyPaths,
  targets,
  unresolvedCodeRabbitThreads,
} from './pr-gate.mjs';

const REPO = 'transcoda/transcoda-plugins';
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const PUSHED = '2026-11-28T10:00:00Z';
const BEFORE = '2026-11-28T09:59:59Z';
const AFTER = '2026-11-28T10:05:00Z';

const facts = (over = {}) => ({
  risky: [],
  truncated: false,
  label: null,
  headSeenAt: PUSHED,
  author: 'owner',
  coderabbit: { review: 'none', unresolved: 0 },
  ownerApproved: false,
  ...over,
});
const label = (at = AFTER, maintainer = true) => ({ at, by: OWNER, maintainer });
const review = (login, state, commit = HEAD, at = AFTER) => ({
  user: { login },
  state,
  commit_id: commit,
  submitted_at: at,
});
const thread = (resolved, login = 'coderabbitai', outdated = false) => ({
  isResolved: resolved,
  isOutdated: outdated,
  comments: { nodes: [{ author: { login } }] },
});
const approvals = (reviews, threads = []) => ({
  coderabbit: {
    review: coderabbitOnHead(reviews, HEAD),
    unresolved: unresolvedCodeRabbitThreads(threads),
  },
  ownerApproved: approvedOnHead(reviews, HEAD, OWNER),
});

describe('decide', () => {
  it('passes our own pull request with no high-risk paths', () => {
    assert.deepEqual(decide(facts()), { state: 'success', description: 'no high-risk paths' });
  });

  it('fails a high-risk path without the label', () => {
    const v = decide(facts({ risky: ['.github/workflows/ci.yml'] }));
    assert.equal(v.state, 'failure');
    assert.equal(v.description, `changes .github/workflows/ci.yml: needs the ${LABEL} label`);
  });

  it('passes a high-risk path with the label added after the last push', () => {
    assert.deepEqual(decide(facts({ risky: ['pnpm-lock.yaml'], label: label() })), {
      state: 'success',
      description: `${LABEL} by ${OWNER}`,
    });
  });

  it('fails when the label predates the last push', () => {
    const v = decide(facts({ risky: ['pnpm-lock.yaml'], label: label(BEFORE) }));
    assert.deepEqual(v, {
      state: 'failure',
      description: `${LABEL} predates the last push: add it again`,
    });
  });

  it('fails a label added by someone who is not a maintainer', () => {
    assert.equal(
      decide(facts({ risky: ['scripts/x.ts'], label: label(AFTER, false) })).state,
      'failure',
    );
  });

  it('treats a cut-short file list as high-risk', () => {
    assert.match(
      decide(facts({ truncated: true })).description,
      /too many files to check: needs the/,
    );
  });

  it("fails an external pull request CodeRabbit reviewed without the owner's approval", () => {
    const v = decide(
      facts({ author: 'external', ...approvals([review(CODERABBIT, 'COMMENTED')]) }),
    );
    assert.deepEqual(v, {
      state: 'failure',
      description: `external: needs ${OWNER} to approve the head commit`,
    });
  });

  it('fails an external pull request CodeRabbit has not reviewed', () => {
    const v = decide(facts({ author: 'external', ...approvals([review(OWNER, 'APPROVED')]) }));
    assert.deepEqual(v, {
      state: 'failure',
      description: 'external: needs CodeRabbit to review the head commit',
    });
  });

  it('fails an external pull request with no review', () => {
    assert.equal(
      decide(facts({ author: 'external' })).description,
      `external: needs CodeRabbit to review and ${OWNER} to approve the head commit`,
    );
  });

  it("passes an external pull request CodeRabbit reviewed with no threads, with the owner's approval", () => {
    for (const state of ['COMMENTED', 'APPROVED']) {
      const both = approvals([review(CODERABBIT, state), review(OWNER, 'APPROVED')]);
      assert.deepEqual(decide(facts({ author: 'external', ...both })), {
        state: 'success',
        description: `no high-risk paths; CodeRabbit reviewed, ${OWNER} approved`,
      });
    }
  });

  it('passes when every CodeRabbit thread is resolved, and ignores threads others started', () => {
    const both = approvals(
      [review(CODERABBIT, 'COMMENTED'), review(OWNER, 'APPROVED')],
      [thread(true), thread(true, 'coderabbitai', true), thread(false, OWNER)],
    );
    assert.equal(decide(facts({ author: 'external', ...both })).state, 'success');
  });

  it('fails an unresolved CodeRabbit thread, an outdated one included', () => {
    const reviews = [review(CODERABBIT, 'APPROVED'), review(OWNER, 'APPROVED')];
    assert.deepEqual(
      decide(facts({ author: 'external', ...approvals(reviews, [thread(false)]) })),
      {
        state: 'failure',
        description: 'external: CodeRabbit has 1 unresolved thread',
      },
    );
    assert.equal(
      decide(
        facts({
          author: 'external',
          ...approvals(reviews, [thread(false, 'coderabbitai', true), thread(false)]),
        }),
      ).description,
      'external: CodeRabbit has 2 unresolved threads',
    );
  });

  it('fails when CodeRabbit reviewed only an older commit', () => {
    const old = approvals([review(CODERABBIT, 'APPROVED', OLD), review(OWNER, 'APPROVED', OLD)]);
    assert.deepEqual(old, { coderabbit: { review: 'none', unresolved: 0 }, ownerApproved: false });
    const ownerNow = approvals([review(CODERABBIT, 'COMMENTED', OLD), review(OWNER, 'APPROVED')]);
    assert.equal(
      decide(facts({ author: 'external', ...ownerNow })).description,
      'external: needs CodeRabbit to review the head commit',
    );
  });

  it("fails when CodeRabbit's latest review of the head requests changes", () => {
    const reviews = [
      review(CODERABBIT, 'COMMENTED', HEAD, BEFORE),
      review(CODERABBIT, 'CHANGES_REQUESTED', HEAD, AFTER),
      review(OWNER, 'APPROVED'),
    ];
    assert.equal(
      decide(facts({ author: 'external', ...approvals(reviews) })).description,
      'external: CodeRabbit requests changes on the head commit',
    );
    const later = [...reviews, review(CODERABBIT, 'COMMENTED', HEAD, '2026-11-28T10:10:00Z')];
    assert.equal(decide(facts({ author: 'external', ...approvals(later) })).state, 'success');
  });

  it('an external pull request on a high-risk path needs the label too', () => {
    const both = approvals([review(CODERABBIT, 'COMMENTED'), review(OWNER, 'APPROVED')]);
    assert.equal(
      decide(facts({ author: 'external', risky: ['docker/Dockerfile'], ...both })).state,
      'failure',
    );
    assert.equal(
      decide(facts({ author: 'external', risky: ['docker/Dockerfile'], label: label(), ...both }))
        .state,
      'success',
    );
  });

  it("passes Renovate with the owner's approval and the label on a high-risk path", () => {
    const owner = approvals([review(OWNER, 'APPROVED')]);
    assert.deepEqual(
      decide(facts({ author: 'renovate', risky: ['pnpm-lock.yaml'], label: label(), ...owner })),
      { state: 'success', description: `${LABEL} by ${OWNER}; ${OWNER} approved` },
    );
  });

  it('fails Renovate on a high-risk path without the label', () => {
    const owner = approvals([review(OWNER, 'APPROVED')]);
    assert.deepEqual(decide(facts({ author: 'renovate', risky: ['pnpm-lock.yaml'], ...owner })), {
      state: 'failure',
      description: `changes pnpm-lock.yaml: needs the ${LABEL} label`,
    });
  });

  it("fails Renovate without the owner's approval, even with CodeRabbit's", () => {
    const coderabbit = approvals([review(CODERABBIT, 'APPROVED')]);
    assert.deepEqual(
      decide(
        facts({ author: 'renovate', risky: ['pnpm-lock.yaml'], label: label(), ...coderabbit }),
      ),
      { state: 'failure', description: `Renovate: needs ${OWNER} to approve the head commit` },
    );
  });

  it('a renovate-named user from a fork stays external and needs both approvals', () => {
    const fake = {
      number: 1,
      state: 'open',
      user: { login: 'renovate', type: 'User' },
      head: { sha: HEAD, repo: { full_name: 'renovate/transcoda-plugins' } },
      labels: [],
      changed_files: 1,
    };
    const owner = approvals([review(OWNER, 'APPROVED')]);
    assert.deepEqual(decide(facts({ author: authorOf(fake, REPO), ...owner })), {
      state: 'failure',
      description: 'external: needs CodeRabbit to review the head commit',
    });
  });

  it("passes release notes with the owner's approval, and fails them without it", () => {
    const owner = approvals([review(OWNER, 'APPROVED')]);
    assert.deepEqual(decide(facts({ author: 'release-notes', ...owner })), {
      state: 'success',
      description: `no high-risk paths; ${OWNER} approved`,
    });
    assert.deepEqual(
      decide(facts({ author: 'release-notes', ...approvals([review(CODERABBIT, 'APPROVED')]) })),
      { state: 'failure', description: `release notes: needs ${OWNER} to approve the head commit` },
    );
  });

  it('release notes on a high-risk path need the label too', () => {
    const owner = approvals([review(OWNER, 'APPROVED')]);
    assert.equal(
      decide(facts({ author: 'release-notes', risky: ['catalog/blocklist.json'], ...owner })).state,
      'failure',
    );
    assert.equal(
      decide(
        facts({
          author: 'release-notes',
          risky: ['catalog/blocklist.json'],
          label: label(),
          ...owner,
        }),
      ).state,
      'success',
    );
  });

  it('reports both rules when both fail, within 140 characters', () => {
    const v = decide(facts({ author: 'external', risky: ['renovate.json'] }));
    assert.equal(
      v.description,
      `changes renovate.json: needs the ${LABEL} label; external: needs CodeRabbit to review and ${OWNER} to approve the head commit`,
    );
    assert.ok(v.description.length <= 140);
    const long = decide(
      facts({ author: 'external', risky: ['.github/CODEOWNERS', 'renovate.json'] }),
    ).description;
    assert.equal(long.length, 140);
    assert.ok(long.endsWith('…'));
  });
});

describe('approvedOnHead', () => {
  it('takes the latest verdict on the head commit, ignoring comments', () => {
    assert.equal(
      approvedOnHead(
        [
          review(CODERABBIT, 'APPROVED', HEAD, BEFORE),
          review(CODERABBIT, 'COMMENTED', HEAD, AFTER),
        ],
        HEAD,
        CODERABBIT,
      ),
      true,
    );
    assert.equal(
      approvedOnHead(
        [
          review(CODERABBIT, 'APPROVED', HEAD, BEFORE),
          review(CODERABBIT, 'CHANGES_REQUESTED', HEAD, AFTER),
        ],
        HEAD,
        CODERABBIT,
      ),
      false,
    );
    assert.equal(approvedOnHead([review(CODERABBIT, 'DISMISSED')], HEAD, CODERABBIT), false);
  });

  it('ignores another account approving', () => {
    assert.equal(approvedOnHead([review('someone', 'APPROVED')], HEAD, CODERABBIT), false);
  });
});

describe('riskyPaths', () => {
  it('finds high-risk paths, renames by either name', () => {
    assert.deepEqual(
      riskyPaths([
        { filename: 'plugins/sonarr/src/index.ts' },
        { filename: 'plugins/sonarr/package.json' },
        { filename: 'catalog/blocklist.json' },
        { filename: 'docs/x.md', previous_filename: 'scripts/sign.mjs' },
        { filename: 'plugins/sonarr/tsdown.config.ts' },
        { filename: '.coderabbit.yaml' },
        { filename: '.github/CODEOWNERS' },
      ]),
      [
        'plugins/sonarr/package.json',
        'catalog/blocklist.json',
        'scripts/sign.mjs',
        'plugins/sonarr/tsdown.config.ts',
        '.coderabbit.yaml',
        '.github/CODEOWNERS',
      ],
    );
  });

  it('finds tool configs, agent and editor settings and git attributes', () => {
    const paths = [
      'vitest.config.ts',
      'packages/arr-common/vitest.config.ts',
      'plugins/sonarr/tsdown.config.mjs',
      'AGENTS.md',
      'plugins/sonarr/CLAUDE.md',
      '.claude/settings.json',
      '.vscode/tasks.json',
      '.cursor/rules/x.mdc',
      '.devcontainer/devcontainer.json',
      '.mcp.json',
      '.gitattributes',
      '.gitmodules',
    ];
    assert.deepEqual(riskyPaths(paths.map((filename) => ({ filename }))), paths);
  });

  it('leaves plugin code, docs, tests and fixtures alone', () => {
    assert.deepEqual(
      riskyPaths([
        { filename: 'plugins/radarr/src/integration.ts' },
        { filename: 'test/fixtures/sonarr/series.json' },
        { filename: 'README.md' },
        { filename: 'plugins/sonarr/src/config.ts' },
        { filename: 'docs/agents.md' },
      ]),
      [],
    );
  });
});

describe('authorOf', () => {
  const pr = (login, headRepo, type = 'User') => ({
    number: 1,
    state: 'open',
    user: { login, type },
    head: { sha: HEAD, repo: headRepo === null ? null : { full_name: headRepo } },
    labels: [],
    changed_files: 1,
  });

  it('the owner from any head, a fork included; another author is external', () => {
    assert.equal(authorOf(pr(OWNER, REPO), REPO), 'owner');
    assert.equal(authorOf(pr(OWNER, `${OWNER}/transcoda-plugins`), REPO), 'owner');
    assert.equal(authorOf(pr(OWNER, null), REPO), 'owner');
    assert.equal(authorOf(pr('someone', REPO), REPO), 'external');
  });

  it('a look-alike of the owner stays external, from a fork or not', () => {
    for (const login of [OWNER.toUpperCase(), `${OWNER}-bot`, ` ${OWNER}`, `${OWNER}[bot]`]) {
      assert.equal(authorOf(pr(login, `${login}/transcoda-plugins`), REPO), 'external', login);
      assert.equal(authorOf(pr(login, REPO), REPO), 'external', login);
    }
    assert.equal(authorOf(pr(OWNER, 'someone/transcoda-plugins', 'Bot'), REPO), 'external');
    assert.equal(
      authorOf(pr(OWNER, 'someone/transcoda-plugins', 'Organization'), REPO),
      'external',
    );
  });

  it('release notes only as github-actions[bot] on a release-notes/ branch of this repository', () => {
    const notes = (login, headRepo, type, ref) => ({
      ...pr(login, headRepo, type),
      head: { sha: HEAD, ref, repo: headRepo === null ? null : { full_name: headRepo } },
    });
    const ACTIONS = 'github-actions[bot]';
    assert.equal(
      authorOf(notes(ACTIONS, REPO, 'Bot', 'release-notes/sonarr-v1.2.0'), REPO),
      'release-notes',
    );
    assert.equal(authorOf(notes(ACTIONS, REPO, 'Bot', 'renovate/x'), REPO), 'external');
    assert.equal(
      authorOf(notes(ACTIONS, 'someone/transcoda-plugins', 'Bot', 'release-notes/x'), REPO),
      'external',
    );
    assert.equal(authorOf(notes(ACTIONS, REPO, 'User', 'release-notes/x'), REPO), 'external');
    assert.equal(
      authorOf(notes('github-actions', REPO, 'User', 'release-notes/x'), REPO),
      'external',
    );
  });

  it('Renovate only as the renovate[bot] app on a branch of this repository', () => {
    assert.equal(authorOf(pr(RENOVATE, REPO, 'Bot'), REPO), 'renovate');
    assert.equal(authorOf(pr(RENOVATE, 'someone/transcoda-plugins', 'Bot'), REPO), 'external');
    assert.equal(authorOf(pr(RENOVATE, REPO, 'User'), REPO), 'external');
    assert.equal(authorOf(pr('renovate', 'renovate/transcoda-plugins'), REPO), 'external');
    assert.equal(authorOf(pr('renovate', REPO), REPO), 'external');
  });
});

describe('labelAdded', () => {
  const withLabel = {
    number: 1,
    state: 'open',
    user: { login: OWNER, type: 'User' },
    head: { sha: HEAD, repo: { full_name: REPO } },
    labels: [{ name: LABEL }],
    changed_files: 1,
  };
  const labeled = (at, login = OWNER, type = 'User') => ({
    event: 'labeled',
    created_at: at,
    actor: { login, type },
    label: { name: LABEL },
  });

  it('takes the last time the label was added, only while it is on', () => {
    assert.deepEqual(labelAdded(withLabel, [labeled(BEFORE), labeled(AFTER)]), {
      at: AFTER,
      by: OWNER,
      bot: false,
    });
    assert.equal(labelAdded({ ...withLabel, labels: [] }, [labeled(AFTER)]), null);
    assert.equal(labelAdded(withLabel, [labeled(AFTER, 'some-app[bot]', 'Bot')])?.bot, true);
  });
});

describe('labelPredatesPush', () => {
  it('removes only a label added no later than the push that started the run', () => {
    assert.equal(labelPredatesPush({ at: BEFORE }, PUSHED), true);
    assert.equal(labelPredatesPush({ at: PUSHED }, PUSHED), true);
    // A run that starts late must not remove a label added after a newer push.
    assert.equal(labelPredatesPush({ at: AFTER }, PUSHED), false);
    assert.equal(labelPredatesPush(null, PUSHED), false);
  });
});

describe('headSeenAt', () => {
  const pr = {
    number: 7,
    state: 'open',
    user: { login: OWNER, type: 'User' },
    head: { sha: HEAD, ref: 'feature', repo: { full_name: REPO } },
    labels: [],
    changed_files: 1,
  };
  const run = (title, at, sha = HEAD, over = {}) => ({
    display_title: title,
    created_at: at,
    head_sha: sha,
    event: 'pull_request_target',
    head_repository: { full_name: REPO },
    ...over,
  });

  it("takes the newest push run of this pull request, not the commit's first sighting", () => {
    assert.equal(
      headSeenAt(
        [
          run('PR gate #7 opened', BEFORE),
          run('PR gate #7 synchronize', PUSHED),
          run('PR gate #7 labeled', AFTER),
        ],
        pr,
      ),
      PUSHED,
    );
    assert.equal(headSeenAt([run('PR gate #7 reopened', PUSHED)], pr), PUSHED);
    assert.equal(headSeenAt([run('PR gate #7 base', PUSHED)], pr), PUSHED);
  });

  it('ignores runs of other pull requests, forks, events and look-alike titles', () => {
    for (const other of [
      run('PR gate #8 synchronize', AFTER),
      run('PR gate #70 synchronize', AFTER),
      run('PR gate #7 synchronize', AFTER, HEAD, { head_repository: { full_name: 'x/y' } }),
      run('PR gate #7 synchronize', AFTER, HEAD, { event: 'workflow_dispatch' }),
      run('PR gate #7 labeled', AFTER),
      run('PR gate #7 edited', AFTER),
      run('x PR gate #7 synchronize', AFTER),
    ]) {
      assert.equal(headSeenAt([run('PR gate #7 synchronize', PUSHED), other], pr), PUSHED);
    }
  });

  it('is unknown when the newest push run is for another commit, or there is none', () => {
    assert.equal(headSeenAt([run('PR gate #7 synchronize', PUSHED, OLD)], pr), null);
    assert.equal(headSeenAt([], pr), null);
  });

  it("matches the titles pr-gate.yml's run-name gives", () => {
    const workflow = readFileSync(
      new URL('../.github/workflows/pr-gate.yml', import.meta.url),
      'utf8',
    );
    assert.ok(workflow.includes("format('PR gate #{0} {1}', github.event.pull_request.number,"));
    assert.ok(workflow.includes("github.event.changes.base && 'base' || github.event.action"));
    // The label removal never waits in a concurrency group; evaluations queue per pull request.
    const invalidate = workflow.slice(
      workflow.indexOf('  invalidate:'),
      workflow.indexOf('  evaluate:'),
    );
    assert.ok(!invalidate.includes('concurrency'));
    assert.ok(workflow.includes('group: pr-gate-${{ github.event.pull_request.number'));
    for (const action of ['opened', 'reopened', 'synchronize', 'base']) {
      assert.ok(PUSH_TITLE.test(`PR gate #12 ${action}`), action);
    }
    assert.equal(PUSH_TITLE.test('PR gate #12 labeled'), false);
  });
});

describe('targets', () => {
  it('takes the number from a pull_request_target event and removes the label after a push', () => {
    assert.deepEqual(
      targets(
        'pull_request_target',
        { action: 'synchronize', pull_request: { number: 7 } },
        undefined,
      ),
      {
        numbers: [7],
        removeLabel: true,
      },
    );
    assert.deepEqual(
      targets('pull_request_target', { action: 'labeled', pull_request: { number: 7 } }, undefined),
      {
        numbers: [7],
        removeLabel: false,
      },
    );
    assert.equal(
      targets(
        'pull_request_target',
        { action: 'edited', changes: { base: {} }, pull_request: { number: 7 } },
        undefined,
      ).removeLabel,
      true,
    );
    assert.equal(
      targets('pull_request_target', { action: 'reopened', pull_request: { number: 7 } }, undefined)
        .removeLabel,
      true,
    );
    assert.equal(
      targets('pull_request_target', { action: 'opened', pull_request: { number: 7 } }, undefined)
        .removeLabel,
      true,
    );
    assert.equal(
      targets(
        'pull_request_target',
        { action: 'edited', changes: { title: {} }, pull_request: { number: 7 } },
        undefined,
      ).removeLabel,
      false,
    );
  });

  it('takes only a well-formed commit from a workflow_run event', () => {
    assert.deepEqual(targets('workflow_run', { workflow_run: { head_sha: HEAD } }, undefined), {
      headSha: HEAD,
      removeLabel: false,
    });
    assert.throws(() =>
      targets('workflow_run', { workflow_run: { head_sha: 'main; rm -rf /' } }, undefined),
    );
  });

  it('takes only a positive integer by hand', () => {
    assert.deepEqual(targets('workflow_dispatch', {}, '12'), { numbers: [12], removeLabel: false });
    for (const bad of ['0', '-1', '1.5', '12 && x', '']) {
      assert.throws(() => targets('workflow_dispatch', {}, bad), bad);
    }
    assert.throws(() => targets('push', {}, undefined));
  });
});

describe('inputsKey', () => {
  const pr = {
    number: 7,
    state: 'open',
    user: { login: 'someone', type: 'User' },
    head: { sha: HEAD, repo: { full_name: 'someone/transcoda-plugins' } },
    base: { ref: 'main' },
    labels: [{ name: 'b' }, { name: 'a' }],
    changed_files: 1,
  };
  const approval = { id: 1, user: { login: OWNER }, state: 'APPROVED', commit_id: HEAD };
  const reviews = [approval];
  it('is the same for the same inputs, in any label order', () => {
    assert.equal(
      inputsKey({ ...pr, labels: [{ name: 'a' }, { name: 'b' }] }, reviews),
      inputsKey(pr, reviews),
    );
  });
  it('changes with the base, the head, a label or a review', () => {
    const key = inputsKey(pr, reviews);
    assert.notEqual(inputsKey({ ...pr, base: { ref: 'next' } }, reviews), key);
    assert.notEqual(inputsKey({ ...pr, head: { ...pr.head, sha: 'f'.repeat(40) } }, reviews), key);
    assert.notEqual(inputsKey({ ...pr, labels: [{ name: 'a' }] }, reviews), key);
    assert.notEqual(
      inputsKey(pr, [...reviews, { id: 2, user: null, state: 'COMMENTED', commit_id: HEAD }]),
      key,
    );
    assert.notEqual(inputsKey(pr, [{ ...approval, state: 'DISMISSED' }]), key);
  });
});
