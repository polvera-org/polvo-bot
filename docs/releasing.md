# Releasing

The steps to publish a version of Polvo: the image, the sandbox template image and the files the
server install fetches. [`.github/workflows/image.yml`](../.github/workflows/image.yml) does the
work; [Published images](../deploy/workspace/README.md#published-images) and
[Releases](../deploy/workspace/README.md#releases) say what each job builds, tests and signs.
Tagging and publishing are the maintainers' to do.

## The rules

- **Both environments exist before a tag is pushed.** In Settings, Environments: `release-push`
  with deployments limited to tags `v*` and no reviewers, and `release` with deployments limited
  to tags `v*` and required reviewers. A job that names an environment that does not exist makes
  GitHub create it on first use with no rules at all: `build`, `template` and `release` would then
  push digests and publish a signed, public release behind nothing but the workflow's own tag
  check, which is no gate. `release` and the tag ruleset are in place; `release-push` is new with
  the single-approval flow and not yet confirmed to exist: create it, with its `v*` rule, before
  the next tag.
- **`prerelease` exists before a version branch builds.** In Settings, Environments: `prerelease`
  with deployments limited to branches `v*.*.*` and no reviewers. It runs every job of
  [`prerelease.yml`](../.github/workflows/prerelease.yml) that pushes or publishes (see
  [Pre-releases](#pre-releases)).
- **A version branch changes only by pull request with `ci ok`.** Its ruleset requires a pull
  request and the `ci ok` check, only maintainers (admins, maintainers, the owner) can create a
  `v*.*.*` branch, and no bot bypasses it. Its head is built as a pre-release that a server
  installs as root, so nothing lands there without passing the checks. Unlike a release, it needs no
  reviewer's approval: only install a pre-release you are willing to test.
- **One version, one tag, never moved.** The workflow refuses a version whose image or sandbox
  image is already tagged, and the tag ruleset refuses moving or deleting a `v*` tag.
- **A version with a pre-release part** (`0.2.0-rc.1`) is published as a pre-release.
  `releases/latest`, which the install command and `polvo upgrade` with no version read, never
  serves one: a release candidate is installed from its own URL.
- **A partial publish uses the version up.** Once `publish` has tagged either image, the version
  cannot run again; fix the cause and release the next one (`-rc.2` after `-rc.1`). A run that
  failed before `publish` tagged anything leaves untagged digests in the packages (delete them
  there) and can run again from the same tag, by hand (Actions, Image, Run workflow, "Use workflow
  from: `v<version>`"). Neither case has happened yet; this follows from the workflow's checks.

## Version branches

Work for a release collects on its version branch, named for the release (`v0.5.0`). It is the
repository's default branch while that release is being built: feature branches are cut from it
and merged into it by pull request, and `node scripts/default-branch.mjs` prints its name. `main`
holds released code only, and moves once per release, by the release pull request. There is no
`dev` branch any more.

```
feature branches ──PR──▶ v0.5.0 (default branch) ──PR "Release 0.5.0"──▶ main ──tag v0.5.0
then: cut v0.6.0 from main, make it the default branch, delete the branch v0.5.0
```

- The branch `v0.5.0` and the tag `v0.5.0` share a name until the branch is deleted, so name the
  ref in full in every command that could mean either: `refs/tags/v0.5.0`, `refs/heads/v0.5.0`.
- A patch release (`0.5.1`) is its own branch `v0.5.1`, cut from the tag `v0.5.0`
  (`git push origin 'refs/tags/v0.5.0^{commit}:refs/heads/v0.5.1'`), released the same way. Merge
  `main` into the current version branch afterwards so the fix is not lost.
- CI checks pull requests into a version branch and its merge groups (`.github/workflows/ci.yml`). The
  release pull request, this repository's default branch into `main`, runs everything (scope mode
  full, `isReleasePr` in `scripts/ci-scope.mjs`): a push to a version branch runs no CI, and a merge
  group checks only what it changed, so `ci ok` on it is the whole branch at its head. Any other
  pull request into `main`, a patch branch's included, gets the ordinary pull request checks.

## Pre-releases

A version branch's head is built as a pre-release on demand (Actions, "Pre-release", "Run
workflow" on the branch) and nightly at 04:17 UTC on the default branch, when commits other than
docs (`docs/`, `*.md`) landed since its newest pre-release. Merging a pull request builds nothing.
A commit already published is a no-op. The build:
[`.github/workflows/prerelease.yml`](../.github/workflows/prerelease.yml) builds and tests both
images through [`image-build.yml`](../.github/workflows/image-build.yml) (the jobs `image.yml`
uses), tags them `<version>`, signs them, and publishes the GitHub pre-release
`prerelease-<version>` with the files `install.sh` fetches, signed by `prerelease.yml` on
`refs/heads/v<X.Y.Z>`. No approval: the owner approves a build when they install it.

- **The version** is `X.Y.Z-pre.<N>.g<commit>`: the branch's version, the number of commits on the
  branch (it only grows: the branch refuses non-fast-forward pushes), and the commit's 12 hex. It
  sorts after the previous release and before `X.Y.Z` and its candidates.
- **The tag is `prerelease-<version>`**, not `v...`: outside the `v*` tag ruleset, never
  `releases/latest`, never in the list `polvo upgrade` with no version reads.
- **Install one** on a server: `sudo polvo upgrade --branch v0.5.0` (the newest build) or
  `--sha <commit>` (that build); the release notes give both commands. A server whose `polvo`
  predates pre-releases (0.4.0) runs the build's own `install.sh` once
  ([deploy/workspace/README.md, "Pre-releases"](../deploy/workspace/README.md#pre-releases)).
- **Forward only.** An install on a pre-release upgrades to newer builds and then to the release;
  going back is a restore of the backup taken before the upgrade.
- **Pruning.** The newest 5 builds per branch are kept; 14 days after `vX.Y.Z` is released none of
  its builds is. The `prune` job runs after each build, weekly, and by hand (Actions, Pre-release,
  Run workflow, "prune only"). It deletes the releases and their tags, and the image versions when
  each package (`polvo`, `polvo-isolation`) grants this repository the Admin role (Package
  settings, Manage Actions access); without that it warns and keeps the images.
- **After the release** the version branch is deleted (step 6 below): its builds stop, and the
  prune removes them 14 days after the release.
- **A half-published build** (a run that broke off after publishing part of it) fails the next run
  of that commit and names what to delete; a fully published one is a no-op.

## Steps

These are the steps for a final release. A release candidate (`<version>-rc.<n>`) is tagged on
the version branch instead, before the release pull request: steps 1 and 2 with the candidate's
version, then its tag on the version branch's commit (`git fetch origin`,
`git tag v<version>-rc.<n> refs/remotes/origin/v<version>`,
`git push origin refs/tags/v<version>-rc.<n>`), then steps 5, 7, 8 and 9. No release pull request
and no next version branch: the final release follows on the same branch.

1. **Raise the version** on the version branch, in one commit, `chore(release): <version>`:
   - `API_VERSION` in [`apps/api/src/compose.ts`](../apps/api/src/compose.ts) (what `/health`
     reports; the workflow refuses a tag that does not match it);
   - `DEFAULT_VERSION` in [`deploy/workspace/install.sh`](../deploy/workspace/install.sh) (a test in
     `scripts/workspace-install.test.mjs` fails when the two differ);
   - the version named in [deploy/workspace/README.md](../deploy/workspace/README.md#published-images);
   - [CHANGELOG.md](../CHANGELOG.md): what the release changes. Each pull request left its entry
     in [`changes/`](../changes/README.md); `node scripts/changelog.mjs preview` shows the notes,
     and `node scripts/changelog.mjs release <version> --date <YYYY-MM-DD>` (the day you tag)
     writes them under `## <version> (<date>)` at the top of CHANGELOG.md, grouped by section,
     deletes the entries, and prints the notes. Then write the release's opening paragraph and its
     "Upgrading from" paragraph under the heading by hand, as earlier releases have them. A release
     candidate leaves the entries in place: run `release` for the final version only.

   Merge it into the version branch like any change, with its checks green.
2. **Check the whole version branch** once, and go on only when it is green. The branch's push
   runs check only what each push changed, so a green head does not prove the branch. Either run
   CI by hand with "Check everything" on (Actions, CI, Run workflow from `v<version>`), or on a
   check host:

   ```sh
   gh workflow run ci.yml --ref v<version> -f full=true
   node scripts/checks-remote.mjs --all --ref origin/v<version> --wait
   ```
3. **Open the release pull request** from the version branch into `main`, and merge it with a
   merge commit (not squash, not rebase, so `main` holds the branch's commits):

   ```sh
   gh pr create --base main --head v<version> --title "Release <version>"
   ```
4. **Tag `main`'s merge commit** `v<version>` and push the tag, by its full name (the branch has the
   same name). The tag starts `image.yml`.

   ```sh
   git fetch origin
   git tag v<version> refs/remotes/origin/main
   git push origin refs/tags/v<version>
   ```
5. **Approve `publish`.** It is the run's one approval. `build` (amd64, arm64), `template` (both
   in `image-build.yml`, which `image.yml` calls) and `release` run in the `release-push` environment (tags `v*` only, no reviewers); `publish` runs in
   `release`, which needs a reviewer's approval. It waits until both architectures and the template
   are built and tested, and nothing is tagged before it. (For 0.1.0-rc.2, when every job was in
   `release`, the run took about 7 minutes and three approvals. The single approval with a release
   published directly has not run on a tag yet; only the stub test in
   `scripts/workspace-install.test.mjs` runs the `gh release create` step.)
6. **Start the next version branch** and make it the default, so new work and a bare
   `gh pr create` go there. Not automated: a workflow would need a token allowed to change the
   repository's settings, for one command per release.

   ```sh
   git push origin origin/main:refs/heads/v<next>
   gh repo edit polvera-org/polvo-bot --default-branch v<next>
   ```

   Then move what still points at the old branch: retarget its open pull requests
   (`gh pr list --base v<version>`, then `gh pr edit <n> --base v<next>`, and push to each or
   close and reopen it so CI runs again: `ci.yml` ignores `edited`); delete the old branch by its
   full name, `git push origin --delete refs/heads/v<version>` (the ruleset protects it from
   deletion, so this needs a maintainer's bypass); and in every clone run
   `git remote set-head origin -a`, which updates the `origin/HEAD` the local checks read when
   offline. In Polvo, set the PR review automation's base branch and the workspace folder's base
   branch to `v<next>`.
7. **Check the release.** `release` attaches the stamped `install.sh`, the other release files,
   `SHA256SUMS` and the signature bundle `SHA256SUMS.sigstore.json` to a release it publishes
   directly (not a draft), with both image digests in its notes. Check the notes name the version
   and both digests. A version with a pre-release part is marked as one.
8. **Add upgrade notes** when the previous release's `polvo` cannot find this one by itself
   ([below](#upgrading-from-the-previous-release)): edit the published release's notes.
9. **Test it on clean machines** with the published files: the matrix and checks in
   [testing-installs.md](testing-installs.md). Findings that need a code change go into the next
   version, never into this tag.

The image packages (`ghcr.io/polvera-org/polvo`, `ghcr.io/polvera-org/polvo-isolation`) are
public: an install pulls them without a login. A package's visibility is set in its settings on
GitHub, not by the workflow, so a new package starts private.

## Upgrading from the previous release

`polvo upgrade` runs the installed `polvo`, so what it can find depends on the version installed,
not on the new one:

- A `polvo` from 0.1.0-rc.2 on, on a release candidate, reads GitHub's list of releases,
  pre-releases included, and finds a newer candidate by itself.
- 0.1.0-rc.1's `polvo` reads only `releases/latest`, which serves no pre-release, so
  `sudo polvo upgrade` there fails with `cannot download .../releases/latest/download/install.sh
  ... none is published yet`. Once a final release is published, it finds that.

When the previous release cannot find the new one, the release notes say how to upgrade, for
example:

````markdown
### Upgrading from <previous version>

Run the install command of this release again (it upgrades in place, and takes a backup first):

```
curl -fsSL https://github.com/polvera-org/polvo-bot/releases/download/v<version>/install.sh | sudo bash
```

or name the version (a `polvo` newer than 0.2.2 reads the digest from this release's `install.sh`):

```
sudo polvo upgrade <version>
```

or, on 0.2.2 and older, name the version and digest:

```
sudo polvo upgrade <version> --digest sha256:<the image digest above>
```
````

The first was tested from 0.1.0-rc.1 to 0.1.0-rc.2 on a clean Ubuntu 24.04 server; the last is
the command `install.sh` hands the upgrade to, not run on its own in that test. `sudo polvo
upgrade <version>` without `--digest` is covered by `scripts/workspace-sandbox.test.mjs` against
stubbed downloads, not yet run against a published release.
