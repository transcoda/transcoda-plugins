# Maintaining transcoda-plugins

How this repository is laid out, built, released and signed. For using the plugins, see the
[README](../README.md); for contributing, [CONTRIBUTING.md](../CONTRIBUTING.md).

## Layout

```
plugins/<name>/            one plugin per directory (kebab-case; also the release tag prefix)
  package.json             @transcoda/plugin-<name>, version, "transcoda": { "sdk": "^1" }
  src/index.ts             default export: definePlugin(...); named export `nodes`
  src/test-util.ts         the plugin's test helpers, imported only by its tests
  tsdown.config.ts         uses scripts/plugin-bundle-config.ts
packages/<name>/           shared code (arr-common for Sonarr and Radarr, media-server for Jellyfin,
                           Emby and Plex); inlined
                           into the bundles that use it, never released on its own
packages/test-utils/       test-only helpers (assertSecretHygiene, and replay/ for recorded service
                           answers); plugin source never imports it
test/
  setup.ts                 runs before every test file; stubs the global fetch so tests cannot
                           reach the network
  fixtures/                recorded-style JSON responses (see its README)
plugins/<name>/fixtures/   recorded service answers per service version, and versions.json, the
                           version matrix (docs/recording.md)
.changes/<plugin>/         release notes, one small file per user-facing change
scripts/
  plugin-bundle-config.ts  shared tsdown config (ESM, node24 target so older hosts still load the bundles, every dependency inlined)
  finalize-bundle.mjs      checks the bundle is self-contained, writes the sha256 file and the
                           <name>-<version>.manifest.json the catalog is built from
  bundle-manifest.mjs      prints what a built bundle announces, including each node's version and
                           migrations (run sandboxed by finalize-bundle)
  check-bundles.mjs        fails when a built bundle uses node:fs, child_process, worker_threads,
                           vm, inspector, process.binding, eval, new Function or the global fetch
  release-notes.mjs        turns .changes/<plugin>/ into the release body, grouped by type (the
                           note format comes from @transcoda/dev-config/changes)
  check-plugins.mjs        manifest rules (name, semver, transcoda.sdk range, no runtime deps), the
                           one SDK pin, the range against the pin and the SDK features the code
                           uses, secret-hygiene.test.ts for every plugin with a secret setting,
                           and test helpers only in src/test-util.ts
  host-check.mjs           starts every built bundle in core's sandboxed host (--check-plugin)
  sign.mjs                 ed25519 keygen / sign / verify (bundles, catalog index, blocklist)
  build-catalog.mjs        GitHub releases -> catalog index.json (one signed entry per version)
  check-blocklist.mjs      validates catalog/blocklist.json
  verify-catalog.mjs       checks every bundle an index lists (checksum and signature) before it is signed
  record/                  the recorder for real service answers, its service containers, the secret
                           scan and the upstream version check (docs/recording.md)
catalog/
  blocklist.json           hand-edited blocklist source; CI signs and publishes it
.github/
  actions/setup            checks out the core repo next to this one and installs both
  workflows/ci.yml         pnpm check, bundle, bundle checks and host check against core's main and
                           released cores (see "Core versions CI tests against"); `ci-ok` sums them up
  workflows/release.yml    builds, signs, attests and releases one plugin per tag, then opens a
                           pull request removing the release notes it published
  workflows/nightly.yml    every check against core's main, nightly; files an issue per failing test
  workflows/main-red.yml   an issue (label `main-red`) while CI, Catalog or Scorecard fails on main
  workflows/record.yml     monthly: moves the version matrices to the newest upstream builds,
                           records again and opens a pull request when anything changed
  workflows/release-note.yml  PR check: a release note or the `no user-facing change` label
  file-size-allowlist.json source files over the 1200-line budget, with their line counts
  workflows/catalog.yml    builds and signs index.json and blocklist.json, pushes to branch `catalog`
  workflows/pr-gate.yml    the `pr-gate` status (see "The pr-gate check"); pr-review.yml re-runs it
                           after a review
  (shared)                 the lockfile source check and the pr-gate status are transcoda/.github's
                           `lockfile` and `pr-gate` actions, pinned by commit; `pnpm check-lockfile`
                           runs the same check (`transcoda-check-lockfile` from @transcoda/dev-config).
                           CI runs it before installing
  CODEOWNERS               every pull request needs the owner's review
```

`plugins/example` is a minimal reference plugin on SDK 1.0: one condition node
(`example:extension-is`) defined with `defineNode`, a `definePlugin({ name: 'example', ... })`
default export (the bare name; `package.json` keeps `@transcoda/plugin-example`) and tests on
`@transcoda/sdk/testing`.

## Plugin rules

- **Self-contained bundles.** Plugins are never `npm install`ed by Transcoda. Everything a
  plugin needs is inlined by tsdown into `dist/<name>-<version>.js`; only `node:` built-ins
  stay external. Plugin manifests therefore have **no `dependencies`** (only
  `devDependencies`) and no install scripts. `pnpm check-plugins` and the bundle step enforce
  this.
- **SDK compatibility.** `"transcoda": { "sdk": "<semver range>" }` in the plugin's
  `package.json` declares the SDK versions it runs on; the plugin host checks it against the
  running core's SDK version before loading the plugin. The range starts at the SDK minor whose
  features the plugin uses: `^1.1` for `damagedOnly` or an output's `shownWhen`, `^1.2` for
  `roots` in an integration test result, `^1.3` for `pluginNetwork`, `^1.6` for a finish node
  with outputs (Sonarr's and Radarr's Rescan). `pnpm check-plugins` checks that the pinned SDK
  satisfies the range and finds `damagedOnly`, `shownWhen` and `pluginNetwork` in the plugin's
  source and the workspace packages it uses; it cannot find `roots` or a finish node's outputs
  reliably, so check those by hand.
- **Secret hygiene.** A plugin with a `secret()` setting has `src/secret-hygiene.test.ts`, which
  runs `test()` and every node on success and failure and checks, with `assertSecretHygiene`
  from `packages/test-utils`, that the secret travels only in `auth` (`pnpm check-plugins`
  requires the file).
- **Node types** are namespaced `<plugin>:<node>` (core uses `core:`).

## The SDK dependency

Plugins get the SDK from npm, exact-pinned (`"@transcoda/sdk": "1.7.0"` today) to the same version
in the root `package.json` and in every plugin's and package's `devDependencies` (it is bundled, so
never a runtime dependency). Move the pin in one pull request across every package when a new SDK
release is out; the SDK's own release steps are in core's
[`docs/releasing.md`](https://github.com/transcoda/transcoda/blob/main/docs/releasing.md).

CI still checks out `transcoda/transcoda` into `.core/` and symlinks it to `../transcoda`, for two
things: `scripts/host-check.mjs` runs every built bundle through core's real plugin host
(`--check-plugin`), and `test/example-workflow.test.ts` cross-checks core's example workflow
against the plugins' node schemas. Locally, keep a core checkout next to this repo for the same
reason.

### Core versions CI tests against

`ci.yml` runs every check once per core version in its matrix: core's `main`, to catch breakage
early, and released tags, because those are what users run:

- the latest release;
- the newest release on Node 24 (`v0.5.0`): bundles target `node24` so that hosts on Node 24 still
  load them, so the host check there runs on that core's own Node version (from its
  `.node-version`);
- the oldest release whose SDK satisfies the lowest `transcoda.sdk` range a plugin declares
  (`v0.1.0`, SDK 1.0.0, for `^1`).

Against an older core, the host check skips a bundle whose range starts above that core's SDK (for
example Sonarr's `^1.6` on SDK 1.0.0) instead of failing it; a core newer than a range still fails.
When a release ships, move the "latest" entry; when a plugin raises its range, or the lowest range
moves, move the oldest one. Core's releases and their SDK versions: `gh release list -R
transcoda/transcoda` and `packages/sdk/package.json` at each tag.

The ruleset requires the `ci-ok` job, which passes only when every matrix job passed, so the
required check keeps its name when the matrix changes.

## Development

Requires Node 26 and the pnpm version in `packageManager` (`npm i -g corepack && corepack enable` picks it up; Node 26 no longer bundles corepack). The field carries the npm tarball's SHA-512 as hex (`pnpm@<version>+sha512.<hex>`), which corepack checks before it runs that pnpm; Renovate's pnpm pull request updates both. By hand: `curl -fsSL https://registry.npmjs.org/pnpm/-/pnpm-<version>.tgz | shasum -a 512`, which matches the `pnpm@<version>` integrity in `pnpm-lock.yaml`.

```bash
pnpm install
```

```bash
pnpm check
```

```bash
pnpm bundle
```

- `pnpm check`: typecheck, lint (Biome), manifest rules, release-note lint, script tests,
  blocklist, lockfile sources, file-size budget, tests (Vitest).
- `node scripts/check-bundles.mjs` (after `pnpm bundle`): static check of every built bundle.
- `pnpm bundle`: builds every plugin to `plugins/<name>/dist/<name>-<version>.js` plus
  `<name>-<version>.js.sha256` (`sha256sum` format; verify with `sha256sum --check`).
- `node scripts/host-check.mjs` (after `pnpm bundle`): builds core's server at `../transcoda` and runs
  every bundle through `--check-plugin`; fails when a bundle does not start or its `sdk` range is not
  satisfied by core's SDK. `pnpm bundle` also writes `<name>-<version>.manifest.json` and fails when
  the bundle's announced name, version or sdk differ from the package. The manifest's `network`
  lists where the plugin may send requests, derived from the integration's `allowedOrigins` by
  `scripts/plugin-network.mjs` exactly as the SDK (1.3.0+) does; the catalog copies it into each
  version and Transcoda shows it in the install dialog. Core refuses a bundle whose own list
  differs from its manifest, so keep the two derivations identical
  (`test/plugin-network.test.ts`). The manifest's `discovery` (SDK 1.7.0+) is the integration's
  own description of how core finds its service on the network, copied as it is; the catalog
  copies it into each version too, and core refuses a bundle or entry whose `discovery` differs
  from its manifest. Older cores ignore the field, so declaring it needs no higher `sdk` range.
- `pnpm format`: apply Biome formatting and import sorting.
- One plugin only: `pnpm --filter ./plugins/example bundle`.

### Property tests

Some tests are properties checked on random input with [fast-check](https://fast-check.dev):
path matching (`packages/arr-common`, `packages/media-server`, Plex), the Discord, Slack and ntfy length limits, title
parsing (TMDB), failure reasons, the catalog and the blocklist check. Each property runs
`FC_NUM_RUNS` cases (100 when unset, so `pnpm check` stays fast; the nightly runs 10000) from a
new random seed every run; `test/fast-check.mjs` sets this for Vitest (through `test/setup.ts`)
and for the script tests.

A failing property prints its counterexample and a line such as
`{ seed: -1220931384, path: "29:2:0", endOnFailure: true }`. To replay exactly that case, pass the
seed and path to the failing `fc.assert` while you fix it, and take them out again afterwards:

```ts
fc.assert(fc.property(/* ... */), { seed: -1220931384, path: '29:2:0' });
```

Then add the counterexample as an ordinary example test next to the property, so it stays checked.
To look harder for a failure locally, raise the count: `FC_NUM_RUNS=100000 pnpm test`.

Biome, the tsconfig base, the release-note format and the file-size budget come from
`@transcoda/dev-config`, and the release-note, PR-title, nightly, main-red and file-size checks
from the actions in [transcoda/.github](https://github.com/transcoda/.github), all at the same tag.
Renovate moves the package and the action pins together in one pull request.

pnpm 12 blocks dependency install scripts; `allowBuilds` in `pnpm-workspace.yaml` lists the
ones that are deliberately left disabled.

`minimumReleaseAge: 4320` in `pnpm-workspace.yaml` makes pnpm take only npm versions at least 3
days old whenever it resolves (`pnpm add`, `pnpm update`, Renovate's lockfile maintenance), the
same wait Renovate keeps. `@transcoda/sdk` is excluded (`minimumReleaseAgeExclude`) so a new SDK
release can be adopted the day it is out. A security fix younger than 3 days does not resolve:
add it to the exclude list in the fix's pull request and take it out again later.

## Versioning and releases

Every plugin is versioned independently with semver in its own `package.json`. To release:

1. Bump `version` in `plugins/<name>/package.json` and merge to `main`.
2. Tag the merge commit `<name>-v<version>` (e.g. `example-v0.1.0`, `sonarr-v1.2.0`) and push
   the tag. Push at most three tags at a time: GitHub starts no workflow for a push of more. If a
   tag got no release run (release tags can't be deleted and pushed again), start it by hand from
   `main`: `gh workflow run release.yml --ref main -f tag=<name>-v<version>`.

The release workflow has two jobs. `build` (no environment, read-only token) first checks that the
tag points at a commit on `main`, then that it matches the manifest version, runs `pnpm check`, builds the bundle, verifies the checksum, runs the
host check, renders the release notes and uploads the unsigned bundle as an artifact. `release`
(the `plugin-signing` environment) checks out the tag for `scripts/sign.mjs` only, installs
nothing and restores no cache, downloads that artifact, verifies the checksum again, signs the
bundle, attests its build provenance
(`actions/attest-build-provenance`) and creates a GitHub release with
`<name>-<version>.js`, `<name>-<version>.js.sha256`, `<name>-<version>.js.sig`,
`<name>-<version>.manifest.json` and `<name>-<version>.intoto.jsonl` attached; the catalog
workflow then publishes the new version (see "Signing and the catalog"). The release is created
as a draft with all five files and published only after that: releases in this repository are
immutable, so a published release's files and tag can't change and nothing is uploaded to it
afterwards (its title and notes stay editable). A file missing from a published release can't be added; release the next
version instead. If the run fails between the two steps, a draft is left behind: delete it, then
re-run the job (the job refuses a tag that already has a release, draft or not). Immutability is
a repository setting (Settings → General → Releases → Enable release immutability); core's
[`docs/dev/ci-release.md`](https://github.com/transcoda/transcoda/blob/main/docs/dev/ci-release.md#immutable-releases)
has the steps. The `.intoto.jsonl` is
the attestation's Sigstore bundle (the signed SLSA build provenance of the `.js`); check a
download with `gh attestation verify <name>-<version>.js --bundle <name>-<version>.intoto.jsonl
--repo transcoda/transcoda-plugins --signer-workflow
transcoda/transcoda-plugins/.github/workflows/release.yml`. The release body names the core version, carries an
`Attestation: <url>` line the catalog reads, and lists the plugin's release notes (below).
Versions with a pre-release suffix (`-beta.1`) are marked as pre-releases.

## Release notes

Every pull request that changes something a user can notice adds a note,
`.changes/<plugin>/<short-name>.md`, with front matter `type: new|improved|fixed|breaking` and
one or two sentences for people who use Transcoda (format in `.changes/README.md`). A pull
request with no user-facing change gets the `no user-facing change` label instead; CI checks
for one of the two. The release workflow pastes the plugin's notes into the release, grouped
New, Improved, Fixed and Breaking.

The catalog carries them on to Transcoda: `scripts/build-catalog.mjs` reads them back from each
release body (`parseNotes`, which follows `renderGroups` in `@transcoda/dev-config/changes`, the
renderer `scripts/release-notes.mjs` uses) into the version's optional `notes`, a list of
`{ "type": "breaking" | "new" | "improved" | "fixed", "text": "..." }`, sorted by type in that
order (a type keeps the body's order). Transcoda's Plugins page shows them as "What's new". The
text is plain text: inline Markdown is reduced to its text (a link to its link text; code spans
lose their backticks but keep their content literal; `**bold**` and `__bold__` lose their markers;
backslash escapes are undone), and a single `*` or `_` stays as it is. A version has at most 20
notes (the first ones by type, so a breaking note is never dropped) of at most 500 characters each
(a longer one is cut and ends in `…`). A release without
notes, or one whose body was written before this, gets no `notes` field. Editing a published
release's notes on GitHub changes the catalog at its next run. Older cores ignore the field, as
they did `network` and `discovery`: core's schema is a plain `z.object`, which drops keys it does
not know.

The notes have to go once they are published, or the plugin's next release publishes them again.
The release workflow does that: after the release, its `remove-notes` job takes the note files the
tag held (the same `.changes/<plugin>/*.md` and `.changes/<plugin>-*.md` the release body was
built from), deletes those still on `main` on a branch `release-notes/<tag>` and opens a pull
request "Release notes: remove the notes <tag> published" with the `no user-facing change` label.
Notes merged after the tag stay for the next release. Merge that pull request. Two things to
know:

- GitHub starts no workflows for a pull request opened with the workflow's own token, so its
  checks do not run; close and reopen it to start them.
- Opening the pull request needs "Allow GitHub Actions to create and approve pull requests"
  (Settings > Actions > General). Without it the job pushes the branch, logs a warning, and the
  pull request is opened by hand from that branch. The job never fails the release run, because
  the catalog workflow publishes only after a successful one.

A plugin bumps its major version when it drops support for an SDK major; widening the
`transcoda.sdk` range is a minor release.

## The pr-gate check

`.github/workflows/pr-gate.yml` posts a commit status `pr-gate` on every pull request's head
commit, through transcoda/.github's `pr-gate` action (pinned by commit; its code, tests and
README are there). Core runs the same action with its own list. It fails unless:

- **A high-risk change carries `risk-approved`.** A pull request that changes `.github/`,
  `scripts/` (signing, the catalog, the blocklist check, the release notes, every check),
  `catalog/` (the blocklist, which a merge publishes signed), any `package.json` or `.npmrc`,
  any `*.config.*` file (every `tsdown.config.ts` and `vitest.config.ts`), `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`, `.node-version`, `renovate.json`, `.coderabbit.yaml`, agent and editor
  settings (`AGENTS.md`, and CLAUDE.md, .mcp.json and the .claude, .vscode, .cursor and
  .devcontainer folders wherever they appear), `.gitattributes` or `.gitmodules` (the `risky`
  globs in `pr-gate.yml`) needs the label. A maintainer adds it by hand after reviewing the head commit, and it
  counts only when it was added after that commit was pushed to this pull request. Every push
  removes it, and so do reopening the pull request and changing its base; re-review and add it
  again. Agents never add
  this label, the owner does.
- **An external pull request is reviewed by CodeRabbit and approved by the owner on its head
  commit.** External means opened by anyone but the owner account (login and account type
  matched exactly; a look-alike name is external), from a fork or not. The owner's own pull
  requests, a fork's included, need neither CodeRabbit nor an approval (the owner can't approve
  their own), only the label on high-risk paths. CodeRabbit
  must have submitted a review (any state) of the current head commit, its latest review there
  must not request changes, and no review thread CodeRabbit started on the pull request may be
  unresolved, outdated ones included (read through GraphQL `reviewThreads`). The owner's
  approving review must be on the head commit too. A later push makes both stale. CodeRabbit
  cannot approve here: its auto-approval is a paid feature, and for a fork it reads its config
  from the fork's branch.
- **Renovate's pull requests need the owner's approval on the head commit**, not CodeRabbit's
  (plus the label, since they change dependency files). Only a pull request opened by the
  `renovate[bot]` app (a Bot account) from a branch of this repository counts; a fork or a
  look-alike name is external.
- **The release workflow's "Release notes: remove the notes <tag> published" pull requests**
  are treated the same way: the owner's approval, and the label if they touch a high-risk path.
  Only `github-actions[bot]` (a Bot account) from a `release-notes/` branch of this repository
  counts.
- **The record workflow's "Tests: record the service fixtures again" pull requests** need the
  owner's approval too, not CodeRabbit's, which skips that bot. Only `github-actions[bot]` (a Bot
  account) from a `record/` branch of this repository counts, and only while every path the pull
  request changes is under `plugins/*/fixtures/`; with any other path it is external.

It runs on `pull_request_target`, so GitHub runs `main`'s copy of the workflow, and the action
comes from its pinned commit of transcoda/.github: the job checks out nothing, installs nothing
and reads the pull request only through the API,
with `pull-requests: write` (only in the job that removes the label), `issues: read`,
`actions: read` and `statuses: write`. The
result is a commit status on the head commit (a check run of `pull_request_target` would attach
to `main`'s commit), posted with the workflow's token. `pr-review.yml` runs on
`pull_request_review` with no permissions and does nothing; its completion starts the gate again
through `workflow_run`, from `main`, which finds the pull request by its head commit through the
API. Resolving a review thread starts no workflow (GitHub Actions has no trigger for it), so the
gate sees it at the next review, label or push event; to re-evaluate by hand: `gh workflow run
pr-gate.yml --ref main -f pr=<number>`.

When the head commit was pushed: the workflow's `run-name` titles every run after its event
(`PR gate #<number> synchronize`; also `opened`, `reopened`, and `base` for a new base). The
action takes the newest such run of this pull request (on its head branch and repository) as the
push time; GitHub stamps a run when the event happens. If that run is for another commit, or there
is none, the push time is now, so no earlier label counts.

The workflow has two jobs. `invalidate` runs only for a push (or an open, reopen or new base) and
removes the label, unless it was added after the push that started the run (a late run must not
undo a newer approval). It has no concurrency group: GitHub keeps one pending run per group and
cancels the one before, so a label or edit event right after a push could otherwise cancel the
removal. `evaluate` runs even when `invalidate` failed or was cancelled, and is given its result:
it then posts `failure` instead of a verdict, since the label may still be on after the push.
`evaluate` runs one at a time per pull request (`pr-gate-<number>`), so an older evaluation never
posts after a newer one. Each evaluation first sets the status to `pending`, so
one that fails half-way leaves a blocking status rather than an earlier success. An evaluation
started by a review (`workflow_run`) queues by head commit instead, since the workflow can't tell
the pull request's number when it picks the group, so it can run beside one for the same pull
request. To keep the last status from older inputs, each evaluation reads the pull request again
after posting: if its head, base, labels or reviews moved meanwhile, it evaluates again (up to
three times, then posts `failure`).

The gate does not wait for CodeRabbit's approval (`reviews.auto_approvals.enabled` in
`.coderabbit.yaml` stays on, but it is a paid feature and has no effect on our plan). When the head commit has no CodeRabbit
review (it skips or pauses some, and its free plan has limits), comment `@coderabbitai review` on
the pull request, and again after new pushes.

## Signing and the catalog

Transcoda only installs official bundles that carry a valid ed25519 signature, and verifies
the catalog index and the blocklist the same way. One key signs all three. It lives in two
secrets of the GitHub **environment** `plugin-signing` (not repository secrets, so no other
job or workflow can read them): `PLUGIN_SIGNING_KEY` (the private key, PKCS8 PEM) and
`PLUGIN_SIGNING_KEY_ID` (the key id, `A-Za-z0-9._-`, at most 64 characters). Only the
`release` job in `release.yml` and the `publish` job in `catalog.yml` declare that
environment, and every action those jobs use is pinned to a full commit SHA. Neither job runs
`pnpm install` or restores a cache: the `build` job before each one installs, tests and builds
with a read-only token and hands its output over as an artifact, so no dependency code runs next
to the key. Those two `build` jobs use no Actions cache either (`cache-mode: none`, and the setup
action's `cache: 'false'`): what gets signed comes from a clean install, never from a pnpm store
an earlier run cached, and they write no cache. CI and the nightly keep the pnpm cache. The signing jobs run only `scripts/sign.mjs` and `scripts/verify-catalog.mjs`, which
import `node:` modules only; keep it that way. Every `actions/checkout` sets `persist-credentials: false`,
except in the two jobs that push with git: `remove-notes` in `release.yml` (the notes branch) and
`publish` in `catalog.yml` (the `catalog` branch).

Settings the maintainer configures once (Settings > Environments > New environment >
`plugin-signing`):

- **Required reviewers:** at least one maintainer (enable "Prevent self-review" if there is a
  second maintainer), so every run that touches the key waits for an approval.
- **Deployment branches and tags:** "Selected branches and tags" with `main` (catalog runs) and
  a tag rule `*-v*` (release runs). Nothing else may deploy to the environment.
- **Environment secrets:** add `PLUGIN_SIGNING_KEY` and `PLUGIN_SIGNING_KEY_ID` here, and
  delete any repository-level secrets of the same names.
- Leave "Allow administrators to bypass" off if the plan offers it, and keep the tag
  `*-v*` creation restricted to maintainers (a tag ruleset), since a pushed tag starts a release.

```bash
node scripts/sign.mjs keygen --out <dir>
```

`keygen` writes `signing-key.pem` (mode 0600, refuses to overwrite) and prints the public key
as 64 hex characters. Pin that public key, with its id, in core's
`apps/server/src/platform/official-plugins.ts`, store the PEM in the secret, and never commit the
PEM. Until a build of Transcoda pins the key, it refuses the official catalog. `sign.mjs sign
<file> --key-id <id>` writes `<file>.sig` and `sign.mjs verify <file> --public <hex>` checks one.

- **Bundles.** The release workflow signs `<name>-<version>.js`, verifies the signature again
  and uploads `<name>-<version>.js.sig` next to the bundle. The signature covers the bundle's
  exact bytes.
- **Catalog.** `.github/workflows/catalog.yml` validates the blocklist and builds `index.json`
  from the releases (each version lists its `signature` url, and its release notes as `notes`,
  see "Release notes") in its `build` job; its `publish`
  job checks that every listed bundle matches its checksum
  and verifies against the key, signs the index, and pushes `index.json`, `blocklist.json` and
  their `.sig` files to the `catalog` branch. It runs after a successful Release run (one started by a tag push or by hand in this repository;
  any other Release run is ignored), on an edit
  of `catalog/blocklist.json` on `main`, or by hand from `main`. A failed index build does not
  keep the blocklist from being published; the job still fails and the branch keeps its
  previous `index.json`.

A signature file is `{ "schema": 1, "alg": "ed25519", "keyId": "<id>", "signature": "<base64
of the 64-byte signature>" }`, beside its document at `<url>.sig`.

### Blocklisting a build

`catalog/blocklist.json` on `main` is the hand-edited source:
`{ "schema": 1, "generated": "<ISO datetime>", "entries": [ ... ] }` (CI sets `generated` when
it publishes). An entry has an `id` (1 to 64 characters, unique), a `reason` (1 to 200
characters, shown to users), `added` (ISO datetime, not later than `generated`), an optional
advisory `url` (https), and a way to name the build: `sha256` (the bundle's 64-character hash)
or `name` with an optional `versions` semver range (`versions` needs `name`). For example, an
entry with `name: "sonarr"`, `versions: "<1.2.1"` and a reason blocks every older Sonarr
build, while one with only a `sha256` blocks that single file. An entry that has both `sha256`
and `name` matches either: the named plugin (in the `versions` range, if given) or the build
with that hash.

`pnpm check` (the `check-blocklist` step) validates the file; merging the change to `main`
publishes it, and running servers pick it up within an hour (or at their next start). Transcoda
stops an installed plugin the list names, with the reason shown on its card, refuses to install
a listed build, and keeps enforcing the last good list when it cannot fetch a new one. One
invalid entry makes the whole document invalid, so check before you merge.

### Rotating the key

1. Generate the new key, add its public key to `official-keys.ts` next to the old one, and
   release core.
2. Switch the `PLUGIN_SIGNING_KEY` and `PLUGIN_SIGNING_KEY_ID` secrets to the new key (new
   releases, the index and the blocklist are then signed with it; old bundles keep their old
   signature and stay valid while the old key is pinned).
3. Remove the old key from `official-keys.ts` two core releases later. A plugin still signed
   with it then stops at its next start with `signed with an unknown key <id>` until it is
   updated to a rebuilt release.

### If the key is compromised

Do these in this order; the order matters because the blocklist and index must be signed by a
key the servers already trust.

1. Generate a new key (`node scripts/sign.mjs keygen --out <dir>`).
2. Release core with the new public key pinned in `official-keys.ts` and the compromised key
   removed.
3. Put the new key and id in the `plugin-signing` environment secrets, then re-sign the index
   and the blocklist with it (run the Catalog workflow by hand from `main`).
4. Add `sha256` entries for every build signed with the compromised key (and any build you
   cannot vouch for) to `catalog/blocklist.json`, merge to `main`, and let the Catalog workflow
   publish it.
5. Re-release the plugins you still support, so they carry a signature from the new key.

Servers running an older core still pin the compromised key and have no protection until they
update to the core release from step 2; say so in the advisory.
