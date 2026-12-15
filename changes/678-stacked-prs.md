---
section: Agents
issues: [678]
---
**Agents stack pull requests that build on each other.** An agent on its computer opens each
pull request on the branch below it and links them into a GitHub stack with `gh api`, merges a
lower branch into the ones above once its head is stable, and you merge them from the bottom up.
`gh stack` itself does not run in a run: it is a gh extension that would need the checkout and
force-pushes, and gh runs on the host. `gh stack` now says what to do instead, and
`gh extension` says why it is refused. Merging a whole stack through `gh api`
(`pulls/<n>/merge-async`) or the merge queue now counts as a merge, so production protection
holds for it too. Pull requests based on an `agent/` or `polvo/` branch are checked by
`scripts/ci-scope.mjs`.
