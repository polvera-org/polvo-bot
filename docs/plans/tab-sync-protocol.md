# Tab Layout Sync Protocol — Minimal `rev`-Based State Machine

> **Status (step 9, December 2026).** This is the protocol the step 9 sync was rebuilt on, written
> by Iza during review and proved with an exhaustive model. The code
> (`apps/web/src/layout/panes/sync.ts`, `store.ts`) follows it, with these changes found in later
> review rounds: a success forgets only its own document from the refused set (not all of them); a
> refused document gets one more try on a later page; the store's version moves only when another
> window's write changes the tabs (or removes the value), never on a write of `rev` or `dirty` alone
> (which made two tabs push each other's answers in a loop); 401 and 403 refuse no document. Line
> numbers and the deletion map in section 2.2 refer to the review bundle `8172c4670` and are history.
> The tests are `apps/web/test/panes-sync.test.ts`, `panes-sync-model.test.ts` (the model of 4.2 over
> the real code) and `panes-store.test.ts`; see the blueprint, section 2.9, for when to run the full
> ones.

- **Context Scope:** `polvo-bot` v0.5.5 multiplexing (step 9: `apps/web/src/layout/panes/sync.ts`, `store.ts`, `apps/web/test/panes-sync.test.ts`, `panes-store.test.ts`), against merged steps 1–4 (`apps/api/src/modules/me/tab-layout.routes.ts`, `packages/shared/src/tab-layout.ts`, `packages/db/src/repos/tab-layouts.ts`).
- **Verdict on server changes:** **None.** The protocol can be made provably correct **client-side only** for one browser window under the existing `GET`/`PUT /api/me/tab-layout` contract, closing Rounds 1, 2, and 3 and passing exhaustive state-space checking to depth 7 (43,293 unique states verified across FIFO and LIFO drains, 0 violations). Every remaining ambiguity is an information-theoretic limit of asynchronous last-write-wins (or cross-process orphaned writes) that is named explicitly in Section 3.

---

## 0. Shapes Considered & Trade-Offs

- **Shape A (Chosen) — Client-only monotonic `rev` + local write generation (`ver`) + per-space `Flight` batch:**
  - Server contract stays untouched (`GET` returns `{ rev, updatedAt, layout }`; `PUT { layout }` increments `rev` atomically in SQL and returns `{ rev, updatedAt, layout }`).
  - `rev` is the sole server write identity (compared numerically, never by document contents).
  - A monotonic in-memory per-space store counter `ver` (`store.version(spaceId)`) is the sole local write identity (replaces `sameTabs(now.layout, sent)` on `PUT` completion, closing an A→B→A content-collision bug found at depth 6).
  - Overlapping `PUT`s from one window (normal `PUT` + `pagehide` keepalive) settle as one `Flight` batch: `dirty` is never cleared until `inFlight.size === 0`, using the highest `rev` in the batch and staying dirty if any overlapping `PUT` failed with an unknown server fate.
  - **Pros:** Zero server/DB/shared/mock churn; deletes ~210 lines of redundant patches from step 9 (`epoch`, `latest`, `mine`/`ownKeys`, `sentLog`/`hashOf`, `again`, `settle`); zero extra `localStorage` keys; zero format change to `polvo.tabs.v2.<spaceId>`.
  - **Cons:** Cannot reject an orphaned `keepalive` `PUT` from a dead/reloaded page or an uncoordinated second window's `PUT` that reorders on the wire before a mid-gap `GET` (Section 3.2). Both are narrow, documented LWW edges.

- **Shape B (Rejected) — Server-assisted conditional `PUT { layout, baseRev }` returning `409 Conflict`:**
  - **Structure:** Add `baseRev` to `tabLayoutPutSchema`, guard `UPDATE ... WHERE rev = $baseRev` in `putTabLayout` (PG + SQLite), return `409` with current `{ rev, layout }` on mismatch, and have the client retry with the new `baseRev` under LWW.
  - **Why rejected:**
    1. Breaks the already-merged Steps 1–4 wire/DB contract (`tabLayoutPutSchema` is `.strict()`), touching 6 files across `@polvo/shared`, `@polvo/db`, `apps/api`, and `apps/web/src/mock` plus contract tests — and complicates schema-invalidated rows (`GET` returns `rev: 0` while the DB row is at `rev >= 1`, which would 409 unless `GET` or `PUT` adds a bypass).
    2. **Still does not eliminate the lost-`PUT`-answer ambiguity:** if `PUT(baseRev=1)` commits at `rev = 2` (response lost) and another device writes `rev = 3`, retrying `PUT(baseRev=1)` gets `409 (rev=3)` — indistinguishable from `PUT(baseRev=1)` never reaching the server while the other device wrote twice. Under LWW the client still overwrites `rev = 3`.
    3. Adds a second round trip on every normal cross-device concurrent write.
  - **If ever wanted later (cost reference):** Optional `baseRev?: number` on `tabLayoutPutSchema` (no SQL migration — `tab_layouts.rev` already exists), conditional `UPDATE` in `packages/db/src/repos/tab-layouts.ts` returning `null` on conflict, `409` branch in `apps/api/src/modules/me/tab-layout.routes.ts` + mock, ~60 lines total. Only justified if real traffic ever shows orphaned cross-reload keepalive races.

---

## 1. The Minimal State Machine (One Browser, One Space)

### 1.1 Minimum State

**A. Persistent cache (shared across windows & reloads, unchanged `polvo.tabs.v2.<spaceId>` JSON):**

| Field | Domain | Meaning |
| --- | --- | --- |
| `layout` | `TabLayout` | Current layout drawn on screen. |
| `rev` | `null \| 0 \| 1, 2, …` | `null`: never talked to the server. `0`: confirmed server had no readable row (`{ rev: 0, layout: null }`). `>= 1`: highest server revision this browser has observed as committed. Monotonically non-decreasing except on a fresh `{ rev: 0, layout: null }` (server reset or unreadable row). |
| `dirty` | `boolean` | `true` iff `layout` has local changes not yet confirmed as the server's latest revision. |

**B. Store in-memory counter (per space, in `LayoutStore`):**

| Field | Domain | Meaning |
| --- | --- | --- |
| `ver` | `0, 1, 2, …` | Monotonic local-observation counter (`store.version(spaceId)`). Incremented on every store write (`change`, `markDirty`, `adopt`, `synced`, `seenEmpty`) AND whenever `read(spaceId)` sees a different raw string in `localStorage` than its last cached read (another window wrote). Never compared by content. |

**C. Page-level per-space flight tracker (`Flight`, lives in a module `Map<spaceId, Flight>`, survives space switches):**

| Field | Domain | Meaning |
| --- | --- | --- |
| `inFlight` | `Map<reqId, sentVer>` | Every `PUT` (normal or keepalive) currently out from this window for this space, mapped to the `ver` it carried. |
| `bestRev` | `number \| null` | Highest `dto.rev` returned by any `PUT` in the current non-empty `inFlight` batch. |
| `bestVer` | `number \| null` | The `sentVer` of the `PUT` that produced `bestRev`. |
| `uncertain` | `boolean` | `true` iff any `PUT` in the current batch failed with a non-4xx error (network error, timeout, 408, 429, 5xx, keepalive-too-large) whose server fate is unknown. |
| `hadSuccess` | `boolean` | `true` iff at least one `PUT` in the current batch returned 200. |
| `hadNormalFail` | `boolean` | `true` iff a normal (non-keepalive) `PUT` in the current batch failed with a non-4xx error. |
| `onIdle` | `fn \| null` | The currently mounted `startSync`'s callback, invoked when `inFlight` drains to empty. |

**D. Per-`startSync` session state (reset on space switch):**

| Field | Domain | Meaning |
| --- | --- | --- |
| `stopped` | `boolean` | `true` after cleanup. |
| `booted` | `boolean` | `false` until the first usable `GET` answers. No `PUT` (normal or keepalive) ever leaves while `booted === false`. |
| `owned` | `boolean` | Initialized to `store.read(spaceId).dirty`. `true` when this window owns pushing the dirty cache (`onLocalChange`, `claim`, or when this window's own `PUT` batch leaves `dirty === true`). Cleared when `dirty` becomes `false`. |
| `getting` | `boolean` | At most one `GET` in flight at a time per `startSync`. |
| `pendingPull` | `null \| false \| true` | A pull deferred while `inFlight.size > 0` (`true` = eager, `false` = poll). Drained when `inFlight` hits `0`. |
| `refused` | `string \| null` | Serialized `JSON.stringify(layout.tabs)` of a 4xx-refused layout (initialized from `refusedMemory?.get() ?? null`). Used **only** to refuse resending an unchanged 4xx document — never for sync order or staleness. |
| `debounce` | `Timer \| null` | 400 ms local-edit debounce. |
| `retry` | `{ waiting, next, reset }` | `[5_000, 15_000, 60_000]` ms backoff ladder for transient failures. |

> **Why `rev: null` vs `rev: 0` matters:** `rev: null` means *this browser has never heard from the server* (so a non-empty server document replaces local v1 tabs or a pre-boot URL tab). Once a fresh boot `GET` answers `{ rev: 0, layout: null }`, `store.seenEmpty` sets `rev = 0`. Any local edit after that carries `rev: 0` (not `null`), so if another device writes `rev = 1` before the 400 ms debounce fires — or across a reload while offline — this browser's post-boot edit is pushed instead of silently replaced. Setting `rev = 0` on a fresh `{ rev: 0, layout: null }` also makes DB resets (`rev: 3` → `rev: 0` → `PUT` returns `rev: 1`) and schema-invalidated rows (`rev: 3` → `rev: 0` → `PUT` returns `rev: 4`) work identically.

---

### 1.2 Events & Transitions

#### Local & Lifecycle Events

| Event | Guard | Transition |
| --- | --- | --- |
| **Start (`startSync`)** | — | Set `owned = store.read(spaceId).dirty`, `refused = refusedMemory?.get() ?? null`, attach `flight.onIdle`, trigger `pull(eager = true)`. |
| **Stop (cleanup / space switch)** | — | `stopped = true`, clear `debounce`, `retry.reset()`, detach listeners and `flight.onIdle = null`. Existing `flight.inFlight` `PUT`s keep running and still update `store` when their batch finishes. |
| **Local change (`onLocalChange`)** | `!stopped` | (`store.change` already wrote `{ layout, rev, dirty: true }` and bumped `ver`.) Set `owned = true`; restart 400 ms `debounce` → on fire: `debounce = null; push()`. |
| **Retry timer fires** | `!stopped` | `push()`. |
| **Focus / visibilitychange (visible)** | `!stopped && current()` | `pull(eager = true)`. |
| **20 s poll (while visible)** | `!stopped && current()` | `pull(eager = false)`. |
| **`pagehide`** | `!stopped && booted && owned && current()` | Read `state` and `curVer = store.version(spaceId)`. If `state.dirty && keyOf(state.layout) !== refused && !flight.carriesVer(curVer)`, call `send(state.layout, curVer, "keepalive")`. |

#### `push()` & `send(layout, sentVer, kind)`

- **`push()` guard:** Return immediately if `stopped || !booted || !current() || flight.inFlight.size > 0`. Read `state` and `curVer = store.version(spaceId)`. Return if `!state.dirty || !owned || keyOf(state.layout) === refused`. Otherwise clear `debounce`, call `send(state.layout, curVer, "put")`.
- **`send(layout, sentVer, kind)`:**
  1. Register `(reqId → sentVer)` in `flight.inFlight`.
  2. Call `Promise.resolve().then(() => deps.put(layout, { keepalive: kind === "keepalive" }))` (catches synchronous `TypeError` on oversized keepalive).
  3. **On 200 `{ rev }`:**
     - `flight.hadSuccess = true`.
     - If `kind === "put"`, `retry.reset()`.
     - Clear `refused = null` and `refusedMemory?.set(null)`.
     - If `flight.bestRev === null || rev > flight.bestRev`: `flight.bestRev = rev; flight.bestVer = sentVer`.
  4. **On 4xx refusal** (`400 <= status < 500`, excluding `408` and `429`):
     - Do **not** set `flight.uncertain` (the server rejected the write and did not commit it).
     - Only if `sentVer === store.version(spaceId)` (or `keyOf(layout) === keyOf(store.read(spaceId).layout)`): set `refused = keyOf(layout)`, persist in `refusedMemory` if `400 | 413`, and call `onRefused(err)` unless `400 | 413` was already persisted in `refusedMemory`. (Prevents an older refused `PUT` from poisoning a newer valid layout.)
  5. **On transient error** (network error, `TypeError` keepalive cap, `408`, `429`, `5xx`, lost response):
     - `flight.uncertain = true`.
     - If `kind === "put"`, `flight.hadNormalFail = true`.
  6. **On `finally`:**
     - Delete `reqId` from `flight.inFlight`.
     - **If `flight.inFlight.size > 0`: return.** (Batch is still open; `dirty` stays untouched until all overlapping `PUT`s finish.)
     - **If `flight.inFlight.size === 0` (batch complete):** snapshot and reset `(bestRev, bestVer, uncertain, hadSuccess, hadNormalFail)` on `flight`:
       - If `bestRev !== null`: call `store.synced(spaceId, bestVer!, bestRev, { keepDirty: uncertain })`.
         - Inside `store.synced`: calls `read(spaceId)` (advancing `ver` if another window wrote). **If `now.rev !== null && bestRev <= now.rev`, no-op.** Else writes `{ layout: now.layout, rev: bestRev, dirty: keepDirty || curVer !== bestVer }`.
       - Else if `uncertain && !store.read(spaceId).dirty`: call `store.markDirty(spaceId)` (a failed `PUT` whose response was lost may have landed on the server after another window marked the cache clean).
       - Call `flight.onIdle?.({ hadSuccess, hadNormalFail, uncertain })`:
         - Read `state = store.read(spaceId)`.
         - If `!state.dirty`: `owned = false`.
         - Else if `hadSuccess || uncertain`: `owned = true` (this window's own `PUT` batch left the cache dirty — e.g., an edit arrived mid-flight, an older `PUT` got the higher `rev`, or an overlapping `PUT` had unknown fate).
         - If `!stopped && state.dirty && owned && keyOf(state.layout) !== refused && debounce === null`:
           - If `hadSuccess`: `push()` immediately (recovers out-of-order older `PUT` or mid-flight edit at once).
           - Else if `hadNormalFail || uncertain`: `retry.next()` (arms 5 s → 15 s → 60 s backoff; never spins offline).
         - If `!stopped && pendingPull !== null && flight.inFlight.size === 0`: pop `eager = pendingPull; pendingPull = null; pull(eager)`.

#### `pull(eager)` & `GET` Answer Table

- **`pull(eager)`:**
  - If `stopped || !current()`: return.
  - If `flight.inFlight.size > 0`: set `pendingPull = eager || pendingPull === true`; return (do not send a doomed `GET` while a `PUT` is out).
  - If `getting`: return.
  - Set `getting = true`, capture `sentRev = store.read(spaceId).rev`.
  - Send `deps.get()`. On reject: `getting = false` (stay on cache, next pull retries). On resolve `dto`: `getting = false`, run the table below.

- **On `GET` answer `dto = { rev, layout }` (with captured `sentRev`, `eager`):**
  1. If `stopped || !current()`: **drop**.
  2. **If `flight.inFlight.size > 0`:** **drop** and set `pendingPull = eager || pendingPull === true` (a `PUT` started after `GET` was sent and is still out; ask again once `inFlight === 0`).
  3. **If `dto.layout === null` (`dto.rev === 0`):**
     - If `sentRev !== store.read(spaceId).rev`: **drop** and call `pull(eager)` once (stale pre-write `GET` that read the empty server before `state.rev` advanced).
     - Else (fresh empty/unreadable server): `booted = true`.
       - If `state.dirty`: call `store.seenEmpty(spaceId)` (sets `rev = 0`, keeps `dirty: true`); if `owned && (eager || !retry.waiting())` → `push()`.
       - Else if `state.layout.tabs.length > 0`: call `store.seenEmpty(spaceId, { claim: true })` (sets `rev = 0, dirty: true`), set `owned = true`; if `eager || !retry.waiting()` → `push()`.
       - Else (`tabs.length === 0`): call `store.seenEmpty(spaceId)` (sets `rev = 0, dirty: false`). **No `PUT`** (empty never writes).
  4. **If `dto.layout !== null` (`dto.rev >= 1`):**

| Condition (`state` vs `dto.rev`) | Meaning | Action |
| --- | --- | --- |
| **`state.rev === null`** (never synced) | Server has tabs; this browser has never synced. | `booted = true`. If `keyOf(state.layout) === refused` → **none** (keep refused tabs). Else → **replace**: `store.adopt(spaceId, dto.layout, dto.rev, { replacing: true })`, `owned = false`, clear `debounce`, `retry.reset()`. |
| **`dto.rev < state.rev`** | **Provably older snapshot** than a write already committed at `state.rev`. | **Drop.** Do not modify cache or `dirty`. If `sentRev !== state.rev`, trigger one fresh `pull(eager)` (cannot loop: the new `GET` carries `sentRev === state.rev`). |
| **`dto.rev === state.rev`**, `dirty === false` | Cache already holds this exact server revision. | `booted = true`. **None** (0 writes, 0 `PUT`s). |
| **`dto.rev === state.rev`**, `dirty === true` | Local unpushed changes on top of `state.rev`. | `booted = true`. If `owned && (eager || !retry.waiting())` → **`push()`**. Never adopt. |
| **`dto.rev > state.rev`**, `dirty === false` | **Strictly newer write** from another device (even if its document happens to equal an earlier local layout!). | `booted = true`. **Adopt**: `store.adopt(spaceId, dto.layout, dto.rev)`, `owned = false`. |
| **`dto.rev > state.rev`**, `dirty === true` | Local unpushed changes vs concurrent remote write (LWW). | `booted = true`. Keep local cache; if `owned && (eager || !retry.waiting())` → **`push()`** (ignored if `refused`). Never adopt. |

---

### 1.3 How Each Lifecycle Case Behaves

- **With vs without a `PUT` in flight:** `pull()` never sends a `GET` while `inFlight.size > 0` (sets `pendingPull`). Any `GET` already sent before the `PUT` started is dropped if `inFlight.size > 0` on arrival (setting `pendingPull`), or dropped by `dto.rev < state.rev` if it arrives after the `PUT` succeeded, or blocked by `state.dirty === true` if the `PUT` failed.
- **Lost `PUT` answer:**
  - Single `PUT`: `inFlight` drains with `bestRev = null, uncertain = true, hadNormalFail = true`. Cache stays `dirty: true` at its prior `rev`; retry ladder (`5s → 15s → 60s`) and eager focus pulls retry the `PUT`.
  - Overlapping `PUT` (normal + keepalive): if one `PUT` answered `rev = 2` and the other failed/lost, `uncertain = true` forces `store.synced(..., { keepDirty: true })` so `rev` advances to `2` while `dirty` stays `true`, and `onIdle` immediately pushes the newest document once more. Even if the lost `PUT` overtook the answering `PUT` at `rev = 3`, the recovery push lands at `rev = 4`!
- **`pagehide` keepalive:** Only fires when `booted && owned && state.dirty && key !== refused && !flight.carriesVer(curVer)`. Shares `flight` with normal `PUT`s. Because `dirty` is not cleared until `inFlight.size === 0`, the highest `rev` in the batch wins, and an older normal `PUT` overtaking a newer keepalive leaves `bestVer !== curVer` → `dirty: true` → immediate recovery push. If the browser refuses an oversized (>64 KB) keepalive, `uncertain = true`: if a 400 ms debounce is pending, it sends a normal `PUT`; if `debounce === null`, `retry.next()` pushes normally if the page stays alive, else `localStorage` stays `dirty: true` for the next visit.
- **Two windows of one browser sharing `localStorage`:**
  - Window 1 edits → `localStorage` becomes `dirty: true`, Window 1 has `owned = true`, Window 2 has `owned = false` (Window 2's focus/20 s polls do not duplicate Window 1's push).
  - If Window 2 also edits while Window 1's older `PUT_1` is in flight and Window 2's `PUT_2` lands first (`rev = 2`, clean), then when Window 1's `PUT_1` lands at `rev = 3`: Window 1's `store.read(spaceId)` sees storage changed (`hit.raw !== raw`) → bumps `ver` → `curVer !== bestVer` → `store.synced` writes `{ layout: newest, rev: 3, dirty: true }` → Window 1 sets `owned = true` and immediately pushes `newest` (`rev = 4`). Same recovery if `PUT_1`'s response is lost while Window 1 is alive (`uncertain && !dirty` → `markDirty` + retry).
  - If Window 1 closes permanently while dirty and Window 2 was already open with `owned = false`, Window 2 keeps the dirty layout in `localStorage` and pushes it on its next local edit or reload (no cross-window heartbeat is added; see Section 3.2).
- **Reload:** `localStorage` preserves `{ layout, rev, dirty }`; `sessionStorage` (`refusedMemory`) preserves 400/413 content refusals (401/403 is page-only). On boot, `owned` initializes from `state.dirty`, boot `GET` runs first, and `rev: 0` ensures a dirty post-boot layout is pushed rather than replaced.
- **Space switch:** `Flight` is stored per `spaceId` on the page. Calling `stop()` on space A clears timers and detaches `onIdle`, while any in-flight `PUT` for space A still runs `store.synced(A, ...)` on batch completion (writing space A's cache without touching space B). Returning to space A starts a new `startSync` attached to the same `Flight`, deferring its boot `GET` and any new `PUT` until space A's existing `inFlight` drains to `0`.

---

## 2. Frozen Store/Sync API & What Gets Deleted vs What Stays

### 2.1 Frozen `LayoutStore` & `SyncDeps` API Changes

Exact additions/changes to `apps/web/src/layout/panes/store.ts` (`LayoutStore` interface, replacing `noteSent`, `sentBefore`, and the old `synced` signature):

```ts
export interface LayoutStore {
  read(spaceId: string): LayoutState;
  change(spaceId: string, fn: (layout: TabLayout) => TabLayout): boolean;
  markDirty(spaceId: string): void;
  adopt(spaceId: string, raw: unknown, rev: number, opts?: { replacing?: boolean }): void;

  /**
   * Monotonic per-space observation counter (in memory, starts at 0). Calls `read(spaceId)` first
   * so any write made by another window (`hit.raw !== raw`) advances it before returning. Also
   * incremented inside `write(spaceId, state)` (covering `change`, `markDirty`, `adopt`, `synced`,
   * `seenEmpty`). Never compared by document contents.
   */
  version(spaceId: string): number;

  /**
   * Records a fresh `{ rev: 0, layout: null }` answer from the server: transitions `rev` to `0`
   * (distinguishing "synced with an empty server" from `rev: null` "never synced", and resetting
   * `rev` after a DB reset or schema-invalidated row). With `{ claim: true }` and non-empty tabs,
   * also sets `dirty: true`. No-op if `now.rev === 0 && now.dirty === nextDirty`.
   */
  seenEmpty(spaceId: string, opts?: { claim?: boolean }): void;

  /**
   * Records that a `PUT` carrying `sentVersion` was committed by the server at `rev`.
   * Calls `version(spaceId)` (which runs `read(spaceId)` first).
   * - Monotonic guard: if `now.rev !== null && rev <= now.rev`, returns without writing.
   * - Otherwise writes `{ layout: now.layout, rev, dirty: opts?.keepDirty === true || curVersion !== sentVersion }`.
   */
  synced(spaceId: string, sentVersion: number, rev: number, opts?: { keepDirty?: boolean }): void;

  subscribe(cb: () => void): () => void;
  onLocalChange(cb: (spaceId: string) => void): () => void;
  onDropNotice(cb: (notice: DropNotice) => void): () => void;
  remoteRev(): number;
}
```

Exact `SyncDeps["store"]` pick in `apps/web/src/layout/panes/sync.ts`:

```ts
store: Pick<
  LayoutStore,
  "read" | "version" | "adopt" | "synced" | "seenEmpty" | "markDirty" | "onLocalChange"
>;
```

Exact `Flight` (may keep exported name `createRequests` / `Requests` or alias to `Flight` so `panes-sync.test.ts` stays minimal):

```ts
export interface BatchIdle {
  hadSuccess: boolean;
  hadNormalFail: boolean;
  uncertain: boolean;
}

export interface Flight {
  add(sentVer: number): number;
  noteSuccess(rev: number, sentVer: number): void;
  noteFailure(kind: "put" | "keepalive"): void;
  /** Removes `id`; when `inFlight.size === 0`, returns the completed batch summary and resets accumulators, else `null`. */
  finish(id: number): {
    bestRev: number | null;
    bestVer: number | null;
    hadSuccess: boolean;
    hadNormalFail: boolean;
    uncertain: boolean;
  } | null;
  count(): number;
  carriesVer(ver: number): boolean;
  onIdle(fn: (summary: BatchIdle) => void): () => void;
  notifyIdle(summary: BatchIdle): void;
}
```

*(Note: `send()` calls `finish(id)`; when it returns a non-null completed batch, `send()` updates `store.synced` / `store.markDirty` unconditionally — even if the sync that started it was stopped by a space switch — and then calls `flight.notifyIdle(summary)` so whichever sync is currently mounted for `spaceId` settles.)*

### 2.2 Exact Deletions from Step 9 (`8172c4670` bundle)

| File (bundle `8172c4670`) | Exact symbols / lines to delete | Why it is gone |
| --- | --- | --- |
| `apps/web/src/layout/panes/store.ts` | `sentKeyOf` (`polvo.tabs.sent.<spaceId>`, L34), `SENT_KEPT` (L35), `hashOf` (L38–50), `sentLog` (L248–272), `LayoutStore.noteSent` & `LayoutStore.sentBefore` (L311, L316), `sent` / `noteSent` / `sentBefore` wiring (L423–425, L495–496) | Root cause of Round 3 (content identity mistaken for write identity). `rev` + `ver` replace it completely; removes the second `localStorage` key per space. |
| `apps/web/src/layout/panes/store.ts` | `sameTabs(now.layout, sent)` inside `synced()` (L455–458) | Replaced by `curVersion !== sentVersion` (fixes the depth-6 A→B→A content-collision bug; `sameTabs` remains only in `read()` L400 and `adopt()` L446 to preserve React object identity). |
| `apps/web/src/layout/panes/sync.ts` | `Sent` interface (L122–125), `fresh` check in `answer()` (L377–383), `Requests.epoch()` & `moves` (L219, L228, L232, L237, L249) | Replaced by `flight.count() > 0` + `dto.rev < state.rev` + `sentRev !== state.rev` for `{ rev: 0, null }`. |
| `apps/web/src/layout/panes/sync.ts` | `Requests.latest(rev)` & `applied` (L217, L229, L239, L244–248) | Folded into `Flight`'s `bestRev`/`bestVer`, committed once when `inFlight.size === 0` through monotonic `store.synced`. |
| `apps/web/src/layout/panes/sync.ts` | `Requests.mine` / `ownKeys` (L220, L250, L281, L313, L355–359) | Replaced by `store.version(spaceId)` + `onIdle` setting `owned = true` whenever this window's own `PUT` batch leaves `dirty === true`. |
| `apps/web/src/layout/panes/sync.ts` | `ours` param & `stale` check in `decide()` (L184, L192, L196, L200), `store.noteSent` / `store.sentBefore` calls (L77, L314, L356, L385) | Content-based staleness is deleted entirely. |
| `apps/web/src/layout/panes/sync.ts` | `again` boolean (L289, L298, L305, L346–350, L362), `settle(now: boolean)` (L345–368), `Requests.carries(key)` (L215, L243) | Replaced by `onIdle({ hadSuccess, hadNormalFail, uncertain })` reading `store.read(spaceId).dirty` and `flight.carriesVer(curVer)`. |
| `apps/web/test/panes-store.test.ts` | `describe("the documents this browser sent", ...)` (L247–276) | Tests the deleted `sentLog`. |

### 2.3 Kept (Unchanged or Simplified)

- **Unchanged:** `apps/api/src/modules/me/tab-layout.routes.ts`, `packages/shared/src/tab-layout.ts`, `packages/db/src/repos/tab-layouts.ts`, `apps/web/src/api/tabLayout.ts`, `apps/web/src/mock/domains/tabLayout.ts`, `apps/web/src/layout/panes/useStage.ts`, and `polvo.tabs.v2.<spaceId>` storage format (`{ v: 2, rev, dirty, tabs }`).
- **Kept in `sync.ts`:** `PUSH_DEBOUNCE_MS`, `POLL_MS`, `RETRY_LADDER_MS`, `watch()`, `ladder()`, `refusal()`, `refusedForContent()`, `refusedMemory`, `onRefused`, `isCurrent`, `pageRequests` (`Map<spaceId, Flight>`), `startSync(deps)` public shape.
- **Changed in `sync.ts`:** `decide()` (15 lines, pure `rev` + `dirty` + `refused`), `pull()` (defers while `flight.count() > 0`, passes `sentRev`), `answer()` (exact table from Section 1.2), `send()` + `onIdle()` (batch settlement, `refused` guarded by `sentVer === store.version(spaceId)`).

---

## 3. Formal Invariants & Truly Ambiguous Sequences

### 3.1 Model-Checker Invariants

Every invariant below is checked from **every reachable state** (and after draining all in-flight messages to quiescence in **both FIFO and LIFO** order):

1. **I1 — No local change lost to an older snapshot:** While `state.dirty === true` and `state.rev !== null`, no `GET` answer ever overwrites `state.layout`. For any `GET` with `dto.layout !== null` and `dto.rev < state.rev`, `state` is never overwritten.
2. **I2 — Server ends on the newest local document:** If a synced/booted window made a local edit (`lastLocalLayout`) and no remote write occurred after it (and `lastLocalLayout` is not 4xx-refused), then at quiescence `server.layout === cache.layout === lastLocalLayout`.
3. **I3 — Not dirty at quiescence unless refused:** At quiescence (all network messages delivered, timers flushed, window running), `state.dirty === false` unless `keyOf(state.layout)` was refused with a 4xx.
4. **I4 — No older `PUT` lands last for a single window:** At quiescence, if the last write applied on the server came from this window, `server.layout === cache.layout` (an older `PUT` that overtook a newer keepalive `PUT` is always followed by a recovery `PUT` carrying the newest layout).
5. **I5 — No ping-pong:** Once quiescent, any number of subsequent `focus`, `visibilitychange`, and 20 s polls send `0` `PUT`s and leave `store.read(spaceId)` object-identical.
6. **I6 — No undo of another device's change:** If a remote device writes `R` while this window is clean with no pending/in-flight `PUT` (and no local edit occurs afterward, and cache is not refused), then at quiescence `server.layout === cache.layout === R` — **even when `R` equals an earlier layout this browser previously sent**.
7. **I7 — Empty never overwrites non-empty without a user action:** A freshly booted empty device (`rev: null, layout: []`) against a non-empty server sends `0` `PUT`s before boot `GET` answers and adopts the server's layout; an empty device against an empty server sends `0` `PUT`s. (Only an explicit user `closeAll` after sync pushes `[]`.)
8. **I8 — A refused document never loops:** Once a document receives a 4xx refusal (other than 408/429), subsequent polls, focus events, retry timers, `pagehide`, and (for 400/413) reloads send `0` `PUT`s for that unchanged document, and remote `GET`s do not overwrite it until a local edit produces a different document.
9. **I9 — Bounded memory and storage:**
   - `localStorage`: **1 key per space** (`polvo.tabs.v2.<spaceId>`), bounded by `MAX_TABS` / `MAX_PANES`. (`polvo.tabs.sent.<spaceId>` is deleted.)
   - `sessionStorage`: at most **1 key per space** (`polvo.tabs.refused.<spaceId>`), cleared on next 200 `PUT`.
   - In-memory per space: `inFlight.size` is bounded by active HTTP requests (at most 1 normal `PUT` + 1 keepalive per distinct `ver` on `pagehide`), `getting` enforces `<= 1` `GET` in flight per window, zero history arrays or hash sets.

### 3.2 Truly Ambiguous Sequences (Least-Bad Resolution & Owner Impact)

Under unconditional last-write-wins (`PUT { layout }` without server write history), **four** narrow sequences are genuinely ambiguous. No client-only protocol can distinguish them without inventing a false rule like `sentBefore` (which breaks I6):

| # | Ambiguous sequence | Why it is indistinguishable | Least-bad resolution | What the owner sees |
| --- | --- | --- | --- | --- |
| **A1** | **Lost `PUT` answer + remote edit:** Laptop sends `PUT([1,2,3])` → server commits `rev = 2`, response lost. Phone adopts `rev = 2`, closes `3` → `PUT([1,2])` commits `rev = 3`. Laptop reconnects still holding `{ [1,2,3], rev: 1, dirty: true }` and pulls `{ rev: 3, [1,2] }`. | Indistinguishable from Laptop's `PUT([1,2,3])` never leaving the laptop (offline) while Phone edited twice ending on `[1,2]` at `rev = 3`. (Even server `baseRev` 409 cannot tell these apart.) | Stay `dirty: true` and retry `PUT([1,2,3])` (owner rule: *never silently lose a tab; a dirty cache pushes*). | Tab `3` returns once on Laptop's retry; closing it again sticks. |
| **A2** | **Orphaned keepalive across reload:** Page 1 sends `keepalive PUT_1([1,2])` on `pagehide` and unloads. Page 2 loads, user opens `3`, `PUT_2([1,2,3])` lands at `rev = 2` (clean). Then Page 1's orphaned `PUT_1([1,2])` arrives late at the server (`rev = 3`). Page 2 pulls `{ rev: 3, [1,2] }`. | Page 1's JS runtime is gone; `{ rev: 3, [1,2] }` is identical to Phone closing tab `3` at `rev = 3`. | Page 2 adopts `[1,2]` at `rev = 3`. (`useKeepStage` immediately puts tab `3` back if `3` is the tab currently on screen.) | An off-screen tab opened in the first second after a reload while an old keepalive was delayed can close; an on-screen tab stays. |
| **A3** | **Two windows of one browser racing `PUT`s + mid-gap `GET` (or Window 1 closes):** Window 1 sends slow `PUT_1([1,2])`; Window 2 edits `[1,2,3]` and lands `PUT_2` at `rev = 2` (clean); `PUT_1` lands at `rev = 3`; Window 2 polls `GET` (`{ rev: 3, [1,2] }`) *before* `PUT_1` finishes at Window 1 (or Window 1 closed). | Identical to Phone closing tab `3` at `rev = 3` (same as A2, and same as two devices racing LWW). Note: if `PUT_1` answers or fails at Window 1 *before* Window 2's `GET`, Window 1 detects `curVer !== bestVer` (or `uncertain`) and recovers `[1,2,3]` at `rev = 4`! | Window 2 adopts `{ rev: 3, [1,2] }` (or Window 1 recovers `[1,2,3]` if `PUT_1` finishes first). | Only possible when editing the same space in two browser windows within one RTT *and* packets reorder *and* a poll lands in the gap. Same LWW outcome as two devices. |
| **A4** | **Two devices simultaneously claiming a schema-invalidated row:** Server row is unreadable (`GET` returns `{ rev: 0, layout: null }`). Laptop's `GET` reads `{ rev: 0, null }`; Phone claims first (`rev = 4`); Laptop receives `{ rev: 0, null }` and claims (`rev = 5`). | Standard concurrent LWW write during an upgrade window. | Laptop's claim lands at `rev = 5`; both devices converge to `rev = 5`. | Last writer wins during the upgrade claim, then both devices converge cleanly. |

*(Also noted for two windows: if Window 1 edits and closes with a failed keepalive while Window 2 was already open with `owned = false`, `localStorage` remains `dirty: true` with the edit intact and pushes on Window 2's next edit or reload.)*

---

## 4. Test Plan

All tests live in `apps/web/test/panes-sync.test.ts` (and store unit tests in `apps/web/test/panes-store.test.ts`), exercising the **real `startSync` and `createLayoutStore`** over fake timers and a controllable fake server.

### 4.1 Named Regression Tests (5 Required)

1. **Round 1 — `GET` during `PUT` answered after `PUT`:** Synced at `rev 1` (`[a, b]`). Close `b` → `PUT([a])` held; `GET` sent before or during `PUT` reads `rev 1` (`[a, b]`). Release `PUT` (`rev 2`), then release `GET` (`rev 1`). Assert cache stays `[a]` at `rev 2`, `dirty: false`, `0` extra `PUT`s, and next edit keeps `b` closed.
2. **Round 2 — `pagehide` keepalive overtaken by older normal `PUT` (both answer orders + lost older answer):**
   - Synced at `rev 1` (`[a]`). Open `b` → normal `PUT_1([a, b])` held. Open `c` → `pagehide` fires `PUT_2([a, b, c], keepalive)`.
   - Subcase 2a: `PUT_2` lands first (`rev 2`), `PUT_1` lands second (`rev 3`), answers delivered in both `(PUT_2, PUT_1)` and `(PUT_1, PUT_2)` orders → assert recovery `PUT_3([a, b, c])` lands at `rev 4`, device clean.
   - Subcase 2b: `PUT_2` lands first (`rev 2`) and answers; `PUT_1` lands second (`rev 3`) and its response is **lost** (network error) → assert `uncertain` keeps `dirty: true`, recovery `PUT_3([a, b, c])` lands at `rev 4`, device clean.
3. **Round 3 — Remote device reverts to a document this browser sent earlier (no undo of remote change):**
   - Synced at `rev 1` (`[1, 2]`). Open `3` → push `[1, 2, 3]` (`rev 2`, clean).
   - Remote device adopts `[1, 2, 3]` and closes `3`, writing **the exact earlier document `[1, 2]`** at `rev 3` (including same tab IDs/layout shape!).
   - Laptop pulls (`focus` and 20 s poll) → assert Laptop adopts `[1, 2]` at `rev 3`, `dirty: false`, **`0` `PUT`s sent**, tab `3` stays closed across 3 more polls.
4. **Depth-6 A→B→A content-collision during in-flight `PUT`:**
   - Synced at `rev 1` (`[a]`). Open `b` (`[a, b]`) → `PUT_1([a, b])` held.
   - While `PUT_1` is out: close `b` (`[a]`), `PUT_1` commits on server (`rev 2`, response still held), remote writes `[a]` (`rev 3`), then user re-opens `b` (`[a, b]`).
   - Now `PUT_1`'s answer (`rev 2`) arrives! Assert `store.synced` sees `curVer !== sentVer`, keeps `dirty: true`, and pushes `[a, b]` to `rev 4` (never falsely clears `dirty` and loses the re-open to `rev 3`).
5. **`rev: null` vs `rev: 0` empty-server boot & DB-reset edge:**
   - Subcase 5a (post-boot edit vs concurrent remote): Fresh empty device (`rev: null, []`) boots against `{ rev: 0, layout: null }` → `rev` becomes `0`. User opens `a` (`rev: 0, dirty: true`) before debounce; Phone writes `[p1]` at `rev 1`; focus `GET` returns `{ rev: 1, [p1] }` before debounce fires → assert Laptop **pushes `[a]`** to `rev 2` (does NOT replace `[a]` as "never synced").
   - Subcase 5b (DB reset / schema-invalidated row): Device cached at `{ [a], rev: 3, dirty: false }` boots against `{ rev: 0, layout: null }` → `seenEmpty(..., { claim: true })` resets `rev` to `0` and pushes `[a]` → server answers `rev 1` (DB reset) or `rev 4` (unreadable row at 3) → device finishes clean at `rev 1` / `rev 4`.
   - Subcase 5c (stale pre-write `{ rev: 0, null }`): `GET` sent while `rev: 0` reads `{ rev: 0, null }`, delayed while local `PUT([a])` commits `rev 1` → delayed `GET` arrives (`sentRev = 0 !== state.rev = 1`) → dropped, never resets `rev` to `0`, never sends a spurious `PUT`.

### 4.2 Explicit-State Exhaustive Model Checker (Depth 7, Real `startSync`)

Add a dedicated `describe("exhaustive model check (depth 7)")` in `apps/web/test/panes-sync.test.ts` (fast — runs in a few seconds with a compact document alphabet `D0=[], D1=[a], D2=[a,b], D3=[a,b,c]`, fixed `counterIds`, and deterministic replay per BFS trace or state-memoized DFS):

- **Separated server execution and response delivery:** The fake server holds every `GET` and `PUT` in two explicit phases (`req`: not yet applied on server; `res`/`err`/`refuse`: applied on server, response awaiting delivery to client). This lets the model explore arbitrary reordering between server commit order and client delivery order.
- **Action set per step:**
  - `edit(d)` for `d ∈ {D0, D1, D2, D3}` (including reverting back to an earlier document and closing all tabs to `D0`).
  - `debounce` (advance `PUSH_DEBOUNCE_MS`), `retry` (advance retry timer).
  - `focus` (eager pull), `poll` (non-eager pull), `pagehide`, `stop` / `start` (space switch).
  - `remote(d)` — **mandatory:** `d` MUST include documents equal to earlier local/server documents (e.g. `D1` after local pushed `D1 → D2`, and `D0`), eliminating the Round 3 blind spot.
  - `getExec(i)`, `getDeliver(i)`, `getFail(i)`.
  - `putExecOk(i)`, `putExecFail(i)`, `putExecLost(i)` (commits on server, rejects on client), `putExecRefuse(i)` (413 for `D_BAD`), `putDeliver(i)`.
- **Start configurations explored:**
  1. Synced steady-state (`sRev=1, cRev=1, doc=D1`, depth 7, with `lost` enabled).
  2. Synced with refusals (`D_BAD`, depth 6).
  3. Fresh empty boot against non-empty server (`sRev=3, sDoc=D2, cRev=null, cDoc=D0`, depth 6 — proves I7).
  4. Fresh empty boot against empty server (`sRev=0, sDoc=null, cRev=null, cDoc=D0`, depth 6 — proves post-boot edit vs remote).
  5. V1 migration boot against empty server (`cRev=null, cDoc=D1, cDirty=true`, depth 6).
- **Quiescence check at every visited state:** Drain pending network & timers in **both FIFO and LIFO** order, then assert **I1–I9** (respecting the explicit A1 lost-`PUT`-answer exception on I6).
- **Strengthen existing fuzz test (`fuzzOnce`):** Update the `remote` branch (`panes-sync.test.ts:1449`) so 50% of remote writes pick a layout **equal to a document this browser previously pushed** (taken from a recorded history array in the harness), not only newly generated random pairs.

---

## 5. Migration Plan for Step 9 (Single Pass)

One builder can execute this cleanly in one pass on top of `step-9c` (`8172c4670`) with **zero server or UI changes**:

| # | File | Change | Est. diff |
| --- | --- | --- | --- |
| 1 | `apps/web/src/layout/panes/store.ts` | Delete `sentKeyOf`, `SENT_KEPT`, `hashOf`, `sentLog`, `noteSent`, `sentBefore`. Add per-space `versions` map bumped on `write()` and on `read()` when `hit.raw !== raw`. Export `version(spaceId)` and `seenEmpty(spaceId, { claim? })`. Change `synced(spaceId, sentVer, rev, { keepDirty? })` to ignore `rev <= now.rev` and compute `dirty = keepDirty || curVer !== sentVer`. | ~+35 / -85 lines (net **-50**) |
| 2 | `apps/web/src/layout/panes/sync.ts` | Replace `Requests` (`epoch`, `latest`, `mine`, `carries(key)`, `settle`) with `Flight` (`inFlight: Map<id, ver>`, `bestRev`, `bestVer`, `uncertain`, `hadSuccess`, `hadNormalFail`, `onIdle`). Delete `Sent`, `fresh`, `ownKeys`, `again`, `stale`/`sentBefore` hook. Update `pull()` to defer when `inFlight.size > 0` and pass `sentRev`. Simplify `decide()` to compare `rev` only. Guard `refused` assignment with `sentVer === store.version(spaceId)`. | ~+130 / -290 lines (net **-160**) |
| 3 | `apps/web/test/panes-store.test.ts` | Delete the `describe("the documents this browser sent")` block; update the `synced` test for `version()` + monotonicity + `seenEmpty()`. | ~+35 / -35 lines |
| 4 | `apps/web/test/panes-sync.test.ts` | Update 3 assertions that tested the old internal mechanics: line 889 (`rev: null` → `rev: 0` after empty-server boot + 413), line 1040 (deferred `GET` mid-`PUT` sends `2` total `GET`s instead of `3`), line 1148 (`dto.rev = 4 > 1` adopts directly without re-pull). Add the 5 named regressions, the depth-7 exhaustive model test over real `startSync`, and equal-document remote writes in `fuzzOnce`. | ~+260 / -25 lines |

**Zero-touch files:** `useStage.ts`, `api/tabLayout.ts`, `mock/domains/tabLayout.ts`, `apps/api/**`, `packages/shared/**`, `packages/db/**`.

### Verification Surface (for Ayan & Vero)
1. Narrow loop while editing: `pnpm --filter @polvo/web test -- test/panes-store.test.ts test/panes-sync.test.ts test/shell-tabs-sync.test.tsx`.
2. Wider fuzz run: `FUZZ_SEEDS=1000 pnpm --filter @polvo/web test -- test/panes-sync.test.ts`.
3. End-of-branch check: `pnpm check:changed` (plus `pnpm lint:root`).
