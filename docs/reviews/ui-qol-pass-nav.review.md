---
title: ui-qol-pass-nav review
created: 2026-12-13
updated: 2026-12-13
tags: [review, nav]
---

# ui-qol-pass-nav review (lane check, N-14)

Scope: `git diff feat/qol-theme...HEAD` on `feat/qol-nav` (the lane's own commits).

## Verdict: PASS WITH FIXES (fixed)

The lane had never been through build, lint or typecheck. Four stages failed; all are fixed in
this review's commits. Test evidence is the final `check:changed` run, see the end.

## Findings

Fixed:

1. `@polvo/shared` build failed. Real error, not stale state: in `nav-prefs.ts` the generic helper
   `unique<T>` was not inferred through `.refine(...)` (TS2322/TS18046). Fixed with explicit type
   arguments.
2. `@polvo/web` typecheck: `useNavPrefs` cast `readonly never[]` (TS2352); `storedAfterMove`
   returned `PlaceId[]` where the wire type is `NavSectionId[]`; an implicit `any` in
   `places-order.test.tsx`; one lint error (unneeded assertion in `wire-chats.test.tsx`).
3. `@polvo/api`: `nav-prefs.test.ts` read `a1` inside an `it.each` table at collection time, when it
   is still unset, so the "duplicate agent" case sent `[undefined, undefined]` and passed for the
   wrong reason. The body is now built when the test runs. Unused import removed.
4. `apps/api/test/fixtures/route-table.txt` lacked the two new routes (route-table test failed).
   Regenerated; it shows both as `private space`, so the guard requires a session and a space the
   user belongs to.
5. Mock `GET /threads` picked each agent's 5 other chats by agent activity; the API picks them by
   the owner's last message (never-written chats after, newest created first) and gives the
   chosen chats the agent's places in the activity-ordered list. The mock now does the same.

Confirmed, no change:

- Auth scoping: user and space come only from `userOf(req)` and `spaceOf(req)`; the body is
  `.strict()` so `userId` and `spaceId` are refused (test). The route table marks both routes
  `private space`; a signed-out request is 401 and a space the user is not in is `space_forbidden`
  (tests). One user's PUT in one space leaves another space untouched (test). The repository test
  covers two users in one space. Gap: no API test signs in a second user (the stack has no sign-up
  or invite helper), so cross-user isolation is proven at the repository and by construction, not
  end to end.
- Limits: lists over 200, duplicates, unknown section ids (`settings` included) and non-uuid agent
  ids are 400 (tests). Dead agent ids are dropped on GET and PUT; unknown stored section ids are
  dropped on GET.
- Migrations: Postgres `0002_nav_prefs.sql` and SQLite `0001_nav_prefs.sql` have the same columns,
  defaults, composite primary key, both cascading foreign keys and `nav_prefs_space_idx`; the
  journal entry `idx: 2` follows `0001_web_push` with a later `when`. The SQLite table is `STRICT`.
  `migrate.test.ts` and the parity test pass. `ORDER BY ... DESC NULLS LAST` in `listThreads` runs on
  both backends (SQLite 3.30 and later).
- Settings is pinned last in both the strip and the dock: both use `useOrderedPlaces`, which passes
  the `foot` places as `pinned` to `Reorderable`; `places-order.test.tsx` covers it.
- Keyboard: `Reorderable` silences dnd-kit's announcements and speaks its own through one
  `role="status"` `aria-live="polite"` region (lifted, moved, dropped, cancelled, with position).
- No raw HTML control added in `apps/web` or `packages/ui` (grep of the diff for `select`,
  `input`, `textarea`, `dialog`; `button` appears only through `@polvo/ui` components).
- A failed save rolls back and toasts (`nav-prefs.test.tsx`). The stored tab format
  `polvo.tabs.v1.<spaceId>` is unchanged. No other API shape changed: `loadThreads` only reorders
  rows; `otherChats` is unchanged.

## Not verified

- A second signed-in user against the live API (see above).
- Postgres: the migration was read, not run; no `TEST_DATABASE_URL` here.
- Screenshots and the keyboard pass belong to N-13, not repeated.
