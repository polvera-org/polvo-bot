<!-- Never paste a real key, token or password here, or in a log you attach. -->

## What this changes

<!-- One or two sentences: what is true after this change, and why. Link the issue if there is one. -->

## How it was checked

- [ ] `pnpm turbo run build`
- [ ] `pnpm lint` and `pnpm typecheck`
- [ ] Tests for what I touched (say which):
- [ ] Database tests ran on Postgres (`TEST_DATABASE_URL`) and/or SQLite (`POLVO_TEST_DB=sqlite`) (or: they were skipped, because ...)

## For a visual change

<!-- Delete this section if nothing on screen changed. Screens are reviewed by a person. -->

- Looked at in: light / dark
- Looked at: phone width (360 px) / wide
- Not looked at:

## Checklist

- [ ] One logical change, with Conventional Commit messages (`feat(web): ...`)
- [ ] New behaviour has a test; a bug fix has a test that failed before
- [ ] Follows `docs/coding-standards.md`: kit components and tokens only in the UI, no secrets in
      logs, transcripts, fixtures or git
- [ ] A changed API shape is changed in `packages/shared`, the route, the web mock and the tests
- [ ] Docs updated where behaviour changed, and a line added to `CHANGELOG.md` under "Unreleased"
- [ ] First contribution: I added the CLA statement from the end of `CLA.md` below

<!-- First contribution only: paste the CLA statement here. -->
