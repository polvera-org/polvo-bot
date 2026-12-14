# nav_prefs: contract (lane 2, step N-2)

Steps N-3 (database), N-4 (API) and N-5 (web) build from this file. Decisions 2 and 3 of
`ui-qol-pass.plan.mdx` apply: section order, agent order and the per-agent dropdown toggles are
stored on the server, per user per space. Open chat tabs stay in the browser and are not part of
this contract.

## 1. Where it lives: the landlord

`nav_prefs` is a **landlord** table (`public` on Postgres, `polvo.db` on SQLite), next to
`space_members` and `push_prefs`.

Why the landlord and not the space database:

- The row is keyed by a user and a space. Both are landlord rows, so both can be real foreign keys
  with `ON DELETE CASCADE`: deleting a user or a space removes the prefs, with no sweep. In a space
  database `user_id` could not reference `user` (on SQLite the space is another file), and
  `test/parity.test.ts` refuses a foreign key on one backend only.
- `push_prefs` is the precedent for per-user preferences: landlord, `src/repos/push.ts`,
  `landlordFns` in `src/index.ts`.
- No other lane touches the landlord migrations, so the numbers below cannot collide. (The hire
  lane takes tenant `0048` and SQLite space `0024`; compaction adds no migration.)

The cost: agent ids are space rows, so the landlord cannot reference them. The API filters agent
ids against the space's live agents (section 5). That is the only cross-database step, and it
happens in the route, not in SQL.

## 2. Table

One row per (user, space). JSON is stored as text on SQLite and `jsonb` on Postgres, read and
written with the `json<T>()` codec (`src/codec.ts`).

| Column | Postgres | SQLite | Notes |
| --- | --- | --- | --- |
| `user_id` | `text NOT NULL`, FK `user(id)` ON DELETE CASCADE | `TEXT NOT NULL`, same FK | |
| `space_id` | `uuid NOT NULL`, FK `spaces(id)` ON DELETE CASCADE | `TEXT NOT NULL`, same FK | |
| `section_order` | `jsonb DEFAULT '[]'::jsonb NOT NULL` | `TEXT DEFAULT '[]' NOT NULL` | `string[]` of section ids |
| `agent_order` | `jsonb DEFAULT '[]'::jsonb NOT NULL` | `TEXT DEFAULT '[]' NOT NULL` | `string[]` of agent uuids |
| `agent_open` | `jsonb DEFAULT '[]'::jsonb NOT NULL` | `TEXT DEFAULT '[]' NOT NULL` | `{ agentId, open }[]` (see 4) |
| `created_at` | `timestamp with time zone DEFAULT now() NOT NULL` | `TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL` | |
| `updated_at` | same as `created_at` | same as `created_at` | written with `stamp(db.kind)` |

Constraints, same names on both (parity test):

- `nav_prefs_user_id_space_id_pk` PRIMARY KEY (`user_id`, `space_id`)
- `nav_prefs_user_id_user_id_fk`, `nav_prefs_space_id_spaces_id_fk`
- index `nav_prefs_space_idx` on (`space_id`) (the PK covers lookups by user)

SQLite table is `STRICT`, like the rest of the landlord baseline.

## 3. Migration files

Verified against the tree on `feat/qol-nav` and every `qol` lane branch (2026-12-13):

| Backend | Folder today | New file |
| --- | --- | --- |
| Postgres landlord | `drizzle/landlord/0000_baseline.sql`, `0001_web_push.sql` | `packages/db/drizzle/landlord/0002_nav_prefs.sql` + entry `idx: 2, tag: "0002_nav_prefs"` in `drizzle/landlord/meta/_journal.json` (no snapshot file; hand-written tenant migrations after 0024 have none either) |
| SQLite landlord | `migrations/sqlite/landlord/0000_baseline.sql` | `packages/db/migrations/sqlite/landlord/0001_nav_prefs.sql` |

Postgres file: copy the statement style of `0001_web_push.sql` (`CREATE TABLE`, then
`ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY ... REFERENCES "public"."user"("id")`, separated by
`--> statement-breakpoint`). SQLite file: copy the `push_prefs` / `space_members` block style of the
SQLite landlord baseline (constraints inline).

Not the tenant `0049` / space `0025` numbers: this table is not in the space database.

## 4. Wire shapes (`packages/shared/src/nav-prefs.ts`, exported from `src/index.ts`)

```ts
import { z } from "zod";

/** Sections the owner may reorder. Settings is not one: it is pinned last and never stored. */
export const NAV_SECTION_IDS = ["overview", "chats", "review", "automations", "pages"] as const;
export type NavSectionId = (typeof NAV_SECTION_IDS)[number];

/** Upper bound on every list, stored or sent. */
export const NAV_PREFS_MAX = 200;

const unique = <T>(key: (v: T) => string) => (list: T[]) =>
  new Set(list.map(key)).size === list.length;

export const navSectionIdSchema = z.enum(NAV_SECTION_IDS);

export const navAgentOpenSchema = z.object({ agentId: z.uuid(), open: z.boolean() }).strict();

export const navPrefsSchema = z.object({
  sectionOrder: z.array(navSectionIdSchema).max(NAV_PREFS_MAX),
  agentOrder: z.array(z.uuid()).max(NAV_PREFS_MAX),
  agentOpen: z.array(navAgentOpenSchema).max(NAV_PREFS_MAX),
  /** ISO time of the last save; null when the user never saved in this space. */
  updatedAt: z.string().nullable(),
});
export type NavPrefsDto = z.infer<typeof navPrefsSchema>;

/** PUT body. Each list is optional; a list that is present replaces the stored one whole. */
export const navPrefsPutSchema = z
  .object({
    sectionOrder: z
      .array(navSectionIdSchema)
      .max(NAV_PREFS_MAX)
      .refine(unique((s) => s), "duplicate section id")
      .optional(),
    agentOrder: z
      .array(z.uuid())
      .max(NAV_PREFS_MAX)
      .refine(unique((s) => s), "duplicate agent id")
      .optional(),
    agentOpen: z
      .array(navAgentOpenSchema)
      .max(NAV_PREFS_MAX)
      .refine(unique((e) => e.agentId), "duplicate agent id")
      .optional(),
  })
  .strict();
export type NavPrefsPut = z.infer<typeof navPrefsPutSchema>;

export const EMPTY_NAV_PREFS: NavPrefsDto = {
  sectionOrder: [],
  agentOrder: [],
  agentOpen: [],
  updatedAt: null,
};
```

Why `agentOpen` is a list of `{ agentId, open }` and not a list of ids: the default (open for the
active agent, closed for the others) depends on which agent is active, so a stored choice must be
able to say "closed" as well as "open". An agent with no entry follows the default.

`NAV_SECTION_IDS` must match `PlaceId` in `apps/web/src/layout/places.ts` minus `settings`. N-8
adds a type-level check in `places.ts` (`satisfies`/assignment from `NavSectionId` to `PlaceId`),
so a new place without a shared id fails the typecheck.

## 5. Routes (`apps/api/src/modules/me/me.routes.ts`, `meRoutes(app, ctx)`)

Register in `apps/api/src/app.ts` beside `pushRoutes` (that is where routes are called; the step's
artifact list names `compose.ts`, which does not register routes). The existing `GET /api/me` in
`modules/instance` stays where it is.

Both routes use the default guard config (no `space: "none"`): the request must carry
`x-space-id`, and the guard has already checked the session, the membership (`getMemberSpace`) and,
for PUT, the origin. User and space come only from `userOf(req).id` and `spaceOf(req).id`; neither
is accepted in the body, query or path (the body schema is `.strict()`).

### `GET /api/me/nav-prefs` → 200 `navPrefsSchema`

1. `getNavPrefs(userId, spaceId)`; no row gives `EMPTY_NAV_PREFS`.
2. Drop stored section ids that are not in `NAV_SECTION_IDS` (a section removed in a later
   version).
3. Drop `agentOrder` ids and `agentOpen` entries whose agent is not live in this space:
   `listAgents(space)` (deleted excluded, `directChatOnly` not set).
4. Answer. GET never writes.

### `PUT /api/me/nav-prefs`, body `navPrefsPutSchema` → 200 `navPrefsSchema`

1. Zod validates the body (fastify-type-provider-zod). Refused with 400 `validation_error`, body
   `{ error: { code, message: "The request is not valid.", details: { issues } } }`, when: an
   unknown key (`userId`, `spaceId`, anything else), an unknown section id (`settings` included),
   an id that is not a uuid, a duplicate, any list over 200 entries.
2. Drop agent ids (from both agent lists) that are not live in this space, silently. They are not
   an error: an agent deleted in another window between render and save must not fail the save.
3. `putNavPrefs(userId, spaceId, patch)`: an upsert that sets only the lists the body names and
   `updated_at`; lists the body leaves out keep their stored value (or `[]` on first insert).
4. Answer with the full prefs after the save, filtered as in GET.

An empty body `{}` is valid: it only bumps `updated_at`.

### Errors (all `{ error: { code, message, details? } }`, from the guard or the error handler)

| Case | Status | Code |
| --- | --- | --- |
| No session | 401 | `unauthenticated` |
| No `x-space-id`, unknown space, or a space the user is not a member of | 403 | `space_forbidden` (same answer for each: no existence leak) |
| Cross-site PUT | 403 | `csrf_forbidden` |
| Body fails the schema | 400 | `validation_error` |

There is no 404: a missing row is the empty prefs.

## 6. Repository (`packages/db/src/repos/nav-prefs.ts`)

```ts
export interface NavPrefs {
  sectionOrder: string[];   // raw; the API filters to NAV_SECTION_IDS (db does not import shared)
  agentOrder: string[];
  agentOpen: { agentId: string; open: boolean }[];
  updatedAt: Date | null;
}
export const getNavPrefs = (db: Db, userId: string, spaceId: string): Promise<NavPrefs>;
export const putNavPrefs = (
  db: Db,
  userId: string,
  spaceId: string,
  patch: Partial<Pick<NavPrefs, "sectionOrder" | "agentOrder" | "agentOpen">>,
): Promise<NavPrefs>;
```

- Exported through `landlordFns` in `src/index.ts`, as `push` is: public forms
  `getNavPrefs(userId, spaceId)` and `putNavPrefs(userId, spaceId, patch)`.
- `putNavPrefs` is one `INSERT ... ON CONFLICT (user_id, space_id) DO UPDATE SET` naming only the
  patched columns plus `updated_at` (the `setPushPrefs` pattern), `RETURNING` the row.
- The repository does no validation beyond types: limits and ids are the API's job.
- Also in N-3 (outside its artifact list, required by the db checks): classify `nav_prefs` in
  `src/usecases/settings-tables.ts` under `landlord.exported`, after `space_members` (it references
  `user` and `spaces`); and add the row to the README's landlord table.

Tests (N-3): no row gives empty lists and `updatedAt: null`; write then read; a second put
overwrites only the lists it names; two users in one space do not see each other's rows; one user
in two spaces does not either; deleting the space removes the row (cascade).

## 7. Merge rules (client side, N-8 and N-9; the hook returns raw lists)

- **Sections**: stored ids first, in stored order; then every reorderable place not in the list,
  in `PLACES` order; Settings last, always. The phone dock applies the same order, then its own
  `wideOnly` filter.
- **Agents**: stored ids that match a live agent first, in stored order; then the others in
  today's order (by activity, then newcomers). Stored ids with no agent are ignored; the next save
  writes the visible order, which drops them. An empty list draws exactly today's roster.
- **Dropdown**: an `agentOpen` entry wins; otherwise open if the agent is active, closed if not.
  A toggle saves the whole `agentOpen` list with that entry set (no entries for agents that only
  follow the default are added).
- A save sends only the list it changed, so a section drag and a dropdown toggle in flight at once
  do not overwrite each other.

## 8. Web (`apps/web/src/api/navPrefs.ts`, N-5)

- `getNavPrefs = () => request<NavPrefsDto>("/me/nav-prefs")` and
  `putNavPrefs = (body: NavPrefsPut) => request<NavPrefsDto>("/me/nav-prefs", { method: "PUT", body })`,
  both with the default `space: true` (sends `x-space-id`).
- `useNavPrefs()` returns `{ sectionOrder, agentOrder, agentOpen, isLoading, save(patch) }`.
  Query key `spaceKey(spaceId, "navPrefs")`; while loading or on a failed GET the lists are empty
  (the app draws today's order).
- `save(patch)` follows `useReplaceEdges` in `api/team.ts`: `onMutate` cancels the query, keeps
  the previous value, sets `{ ...before, ...patch }`; `onError` restores it and calls
  `useToast().toast({ variant: "danger", title: "Could not save the new order." })` (a toggle:
  "Could not save that."); `onSuccess` sets the server's answer.
- Mock (`apps/web/src/mock/domains/navPrefs.ts`, spread into `mock/domains/index.ts`): both routes
  from an in-memory table keyed by `ctx.spaceId`, validated with `navPrefsPutSchema` through the
  mock's `parse`, same merge-on-PUT and same 400 for a bad body. The mock has no agent filtering
  beyond the fixture agents' ids.

Tests (N-5): a save shows at once; a failed PUT rolls back to the previous lists and shows the
toast.
