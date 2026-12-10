# Changelog entries

A pull request with a change someone using or running Polvo would notice adds one file here,
`changes/<issue>-<short-slug>.md`. Use the issue's number, or the pull request's when there is no
issue; the slug is lower case words joined by `-`. Each pull request adds its own file and never
edits a shared one, so two open pull requests never conflict on the changelog. Do not add lines to
[CHANGELOG.md](../CHANGELOG.md): it holds released versions only.

At release, `node scripts/changelog.mjs release <version>` puts every entry under
`## <version> (<date>)` in CHANGELOG.md, grouped by section in the order below (within a section,
by file name), and deletes the files. `node scripts/changelog.mjs preview` prints what that would
write; `node scripts/changelog.mjs check` (part of `pnpm lint:root`) checks every file here.

`check` also refuses a pull request that adds lines to CHANGELOG.md outside a release, but only
where it can compare with the base: run `pnpm lint:root` or `pnpm check:changed` in a full clone.
CI does not enforce that part. Its static job checks out a single commit, so there `check` tests
the entries and refuses an `## Unreleased` heading, and says "CHANGELOG.md not compared" for the
rest. A reviewer refuses a pull request that adds lines to CHANGELOG.md outside a release. The
pull request template in `.github/` still asks for a line under "Unreleased"; ignore that line and
add a file here.

## An entry

```markdown
---
section: Agents
issues: [402]
---
**crabagent's runs are charged once per model request.** Where polvo estimates a crabagent run's
cost, it counted the whole conversation again on every tool call. Each model request now counts
once, from crabagent's own token count.
```

- `section`: one of the sections below, as written there.
- `issues`: optional. The issues the entry closes, shown at its end as `(#402)` (`[344, 313]`
  gives `(#344, #313)`); leave out a number the text already names.
- The text: one paragraph, no blank line, no leading `- ` (the release adds it and indents the
  rest), lines of at most 98 characters. A bold first sentence says what changed, in the reader's
  terms; the rest says what it means for them, in the same voice as CHANGELOG.md.

## Sections

- `Server install`: installing, upgrading, backups and the server's own settings.
- `Agents`: agents, their harnesses, runs and costs.
- `Chat`: the chat and its composer.
- `Routines`: routines and automations.
- `Voice calls`: dictation and calls.
- `Team`: members, invitations and roles.
- `Setup and settings`: first setup and the settings screens.
- `Look`: how the app looks.
- `Review loop`: pull request reviews and fixes.
- `Work loop`: the work loop and its board.
- `Security`: what protects the install, its keys and its data.
- `Docs`: documentation.
- `Contributing`: how the project is built, checked and released.
- `Fixes`: fixes of what did not work as it should.
