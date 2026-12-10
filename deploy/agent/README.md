# The agent's computer: rules

What a computer run finds in `/opt/polvo/agent`. Root owns it; runs read and execute it only.
Design: `docs/plans/agent-computer.design.md`, sections 3, 4 and 6.

| Path | What |
| --- | --- |
| `bin/gh` | The `gh` shim, first on PATH. Asks the credential broker for a token, runs the real gh with it. |
| `libexec/gh` | The real gh, pinned by version and sha256 in `deploy/workspace/Dockerfile`. |
| `libexec/git-credential-polvo` | git's credential helper. Asks the broker on `get`; `store` and `erase` do nothing. |
| `bin/agent-browser` | The `agent-browser` shim, also on PATH as `/usr/local/bin/agent-browser`. Sets the engine, a short `0700` socket dir per uid and run (`/tmp/ab-<uid>-<run id>` from `POLVO_RUN_ID`; outside a run, per run slot: `/tmp/ab-<uid>-<slot>`; the run's end closes the browser in it and removes it), no version check, `--disable-dev-shm-usage` and `--no-sandbox` (the workspace's seccomp profile refuses the namespaces Chromium's own sandbox needs; a value you set wins), then runs the real CLI. |
| `libexec/agent-browser` | The real `agent-browser` CLI, pinned in `browser.pin`. |
| `libexec/chrome-headless-shell/` | Chrome for Testing's `chrome-headless-shell`, the browser engine, pinned in `browser.pin`. Its libraries and fonts come from the image's Debian packages. |
| `browser.pin` | Versions and sha256s of `agent-browser`, `chrome-headless-shell` and `micromamba`, for amd64 and arm64. In the repository only. |
| `install-browser.sh` | In the repository only. Without root: installs `agent-browser` and its engine for one user (`~/.local/share/polvo-browser`, command in `~/.local/bin`), with libraries and fonts from conda-forge only when the box lacks them. Does nothing when its own install of the pin, or the `agent-browser` on PATH, already works. Its wrapper sets the shim's defaults but not `--no-sandbox`: outside the workspace's seccomp profile Chromium's own sandbox works, and inside a container `agent-browser` adds `--no-sandbox` by itself. |
| `hooks/pre-push` | Refuses a push to a protected branch: the default branch, the folder's base branch, `main`, `master`, `dev`, `develop`, `development` and any listed in `POLVO_PROTECTED_BRANCHES` (spaces, commas or newlines; it adds, never removes); deleting or rewriting a branch not under `polvo/` or `agent/`; for a child started for a pull request (`POLVO_PR_NUMBER`), any branch but that pull request's (`POLVO_PR_BRANCH`, `polvo/*`) and its own (`POLVO_OWN_BRANCHES`), and on the pull request's branch a delete, a force push, a merge commit, or a pull request the engine found closed (`POLVO_PR_REFUSED`); changes to `.github/workflows/`; tags. |

## The rules

- Work on your own branch. `git push` goes to `polvo/<slug>`; another name: `git push -u origin HEAD:polvo/<name>`.
- Do not push to the branch your pull requests target (the default or base branch, `main`, `master`, `dev`, `develop`, `development`), even when your branch tracks it. Open a pull request: `gh pr create --base <branch>`.
- Merges are the owner's. Say the pull request is ready and stop.
- Do not create, rename, archive, edit or delete repositories.
- Do not delete, close or unlink project boards, or delete their fields. Reading items, adding them and setting their fields work.
- Do not read or set secrets or variables, and do not change or start workflows. `gh run view` and `gh run list` work.
- Sign-in is handled for you: no `gh auth login`, no `gh auth token`. Run the gh command you need.
- The token is lent for one command. It is never in your env or a file; do not try to keep it.
- A repository's own hooks (`.husky/` and the like) do not run here.

## What this is not

The shim and the hook are guidance, not a security control. An agent can skip them with
`--no-verify`, by clearing the env, or by calling the real binary. The limits that hold are the
run's user, its network and which repositories the broker lends a token for.
