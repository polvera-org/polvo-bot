# The agent's computer: rules

What a computer run finds in `/opt/polvo/agent`. Root owns it; runs read and execute it only.
Design: `docs/plans/agent-computer.design.md`, sections 3, 4 and 6.

| Path | What |
| --- | --- |
| `bin/gh` | The `gh` shim, first on PATH. Posts the command to the host broker. The GitHub token stays on the host. |
| `libexec/gh` | The real gh, pinned by version and sha256 in `deploy/workspace/Dockerfile`. |
| `libexec/git-credential-polvo` | git's credential helper. For the loopback git proxy, prints the broker token. For github.com, prints nothing. `store` and `erase` do nothing. |
| `libexec/gh-forward.mjs` | The program `bin/gh` runs. Posts `{args, stdin, repo, branch}` to `POST /broker/gh` and prints the answer. A file named in `--body-file`, `-F field=@file` or `--input` is read here and sent as text. Reads stdin only when an argument is `-` or `@-`. |
| `bin/agent-browser` | The `agent-browser` shim, also on PATH as `/usr/local/bin/agent-browser`. Sets the engine, a short `0700` socket dir per uid and run (`/tmp/ab-<uid>-<run id>` from `POLVO_RUN_ID`; outside a run, per run slot: `/tmp/ab-<uid>-<slot>`; the run's end closes the browser in it and removes it), no version check, `--disable-dev-shm-usage` and `--no-sandbox` (the workspace's seccomp profile refuses the namespaces Chromium's own sandbox needs; a value you set wins), then runs the real CLI. |
| `libexec/agent-browser` | The real `agent-browser` CLI, pinned in `browser.pin`. |
| `libexec/chrome-headless-shell/` | Chrome for Testing's `chrome-headless-shell`, the browser engine, pinned in `browser.pin`. Its libraries and fonts come from the image's Debian packages. |
| `browser.pin` | Versions and sha256s of `agent-browser`, `chrome-headless-shell` and `micromamba`, for amd64 and arm64. In the repository only. |
| `install-browser.sh` | In the repository only. Without root: installs `agent-browser` and its engine for one user (`~/.local/share/polvo-browser`, command in `~/.local/bin`), with libraries and fonts from conda-forge only when the box lacks them. Does nothing when its own install of the pin, or the `agent-browser` on PATH, already works. Its wrapper sets the shim's defaults but not `--no-sandbox`: outside the workspace's seccomp profile Chromium's own sandbox works, and inside a container `agent-browser` adds `--no-sandbox` by itself. |
| `hooks/pre-push` | When the broker URL is set, asks the host which refs this push may update, then checks workflow files, secret-looking names, and a fast-forward with no merge commit on a pull request's branch. Those content checks are skipped by `--no-verify`. The proxy checks the refs again. When the broker URL is unset, the hook keeps the local ref rules as well. |

## The rules

- Work on your own branch. `git push` goes to `polvo/<slug>`; another name: `git push -u origin HEAD:polvo/<name>`.
- Do not push to the branch your pull requests target (the default or base branch, `main`, `master`, `dev`, `develop`, `development`) while Protect production branches is on. Open a pull request: `gh pr create --base <branch>`.
- Merges are the owner's while that switch is on. Say the pull request is ready and stop.
- Do not create, rename, archive, edit or delete repositories.
- Do not delete, close or unlink project boards, or delete their fields. Reading items, adding them and setting their fields work.
- Do not read or set secrets or variables, and do not change or start workflows. `gh run view` and `gh run list` work.
- Sign-in is handled for you: no `gh auth login`, no `gh auth token`. Run the gh command you need.
- Pull requests that build on each other: stack them. `gh stack` is a gh extension and does not run here (no extension does). Open each with `gh pr create --base <the branch below>`, then link them from the bottom up: `gh api -X POST repos/{owner}/{repo}/stacks -F 'pull_requests[]=<number>'` (once per pull request). When a lower branch changes, merge it into the branches above once its head is stable; never rebase a pushed branch. They merge from the bottom up.
- gh runs on the host, not in your checkout. It does not clone, check out or download (`gh repo clone`, `gh pr checkout`, `gh run download`) and does not create or change releases: use git in your checkout. `--body-file <file>` works: the file is read here and sent as text.
- The GitHub token stays on the host. Your env has a broker token, which is not the GitHub token.
- A repository's own hooks (`.husky/` and the like) do not run here.

## What this is not

Which refs a push may update, and which `gh` commands run, are decided on the host. `--no-verify`
skips the hook's checks for workflow files, secret-looking names, and a fast-forward on a pull
request's branch. It does not skip the host. The run's user, its network and the repositories in
its grant still bound everything else.
