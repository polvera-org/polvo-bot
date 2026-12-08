---
section: Contributing
---
**`dev` is retired; work goes into the version branch.** Feature branches are cut from the
current version branch (`v0.5.0`), which becomes the repository's default branch, and pull
requests go into it; the version branch goes to `main` by one release pull request, and the
release is tagged there. CI checks pull requests into a version branch and pushes to it.
`pnpm check:changed`, `pnpm checks`, `pnpm test:affected` and `scripts/checks-remote.mjs`
compare with the default branch; `node scripts/default-branch.mjs` prints it.
[docs/releasing.md](docs/releasing.md#version-branches) has the cycle.
