#!/usr/bin/env node
// The mutation check of the tab sync (opt-in, not part of CI): breaks each rule of
// src/layout/panes/sync.ts, store.ts and useStage.ts one at a time and runs the sync suites on it;
// every mutant must make them fail. Run it after changing those rules, and add a mutant for a new
// one:
//
//   pnpm --filter @polvo/web test:sync-mutants            every mutant (several minutes)
//   pnpm --filter @polvo/web test:sync-mutants ring ...   only mutants whose name has one of these
//   MUTANTS=0:10 pnpm --filter @polvo/web test:sync-mutants   only mutants 0 to 9 (in list order)
//
// The suites run at their every-run size (the quick model and fuzz); a mutant that times out is
// counted as caught (a loop). The source is put back after each mutant, also on Ctrl-C.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const SYNC = "src/layout/panes/sync.ts";
const STORE = "src/layout/panes/store.ts";
const STAGE = "src/layout/panes/useStage.ts";
const SUITES = [
  "test/panes-sync.test.ts",
  "test/panes-store.test.ts",
  "test/shell-tabs-sync.test.tsx",
  "test/panes-sync-model.test.ts",
];
const TIMEOUT_MS = 150_000;

/** [name, file, text in the file (exactly once), what it becomes]. */
const MUTANTS = [
  [
    "synced: no monotonic guard",
    STORE,
    "    if (now.rev !== null && rev <= now.rev) return;\n",
    "",
  ],
  [
    "synced: content of version ignored",
    STORE,
    "dirty: opts.keepDirty === true || current !== sentVersion,",
    "dirty: opts.keepDirty === true,",
  ],
  [
    "synced: keepDirty ignored",
    STORE,
    "dirty: opts.keepDirty === true || current !== sentVersion,",
    "dirty: current !== sentVersion,",
  ],
  ["version: other window's write not seen", STORE, "    if (hit) bump(spaceId);\n", ""],
  [
    "seenEmpty: claim ignored",
    STORE,
    "const dirty = now.dirty || (opts.claim === true && now.layout.tabs.length > 0);",
    "const dirty = now.dirty;",
  ],
  ["flight: batch settles at each answer", SYNC, "      if (inFlight.size > 0) return null;\n", ""],
  [
    "flight: last answer wins, not highest rev",
    SYNC,
    "      if (batch.bestRev === null || rev > batch.bestRev) {",
    "      if (true) {",
  ],
  ["flight: failure not uncertain", SYNC, "      batch.uncertain = true;\n", ""],
  [
    "finish: uncertain clean not marked dirty",
    SYNC,
    "} else if (done.uncertain && !store.read(spaceId).dirty) store.markDirty(spaceId);",
    "}",
  ],
  [
    "settle: no push after success",
    SYNC,
    '  if (done.hadSuccess) return "push";',
    "  if (done.hadSuccess) return null;",
  ],
  [
    "settle: batch does not take ownership",
    SYNC,
    "    else if (done.hadSuccess || done.uncertain) st.owned = true;\n",
    "",
  ],
  [
    "settle: failure no ladder",
    SYNC,
    '  if (done.hadNormalFail || done.uncertain) return "retry";',
    "  if (done.hadNormalFail || done.uncertain) return null;",
  ],
  ["decide: older answer not dropped", SYNC, '  if (rev < state.rev) return "drop";\n', ""],
  [
    "decide: dirty adopts",
    SYNC,
    '  if (state.dirty) return "push";\n  return rev',
    '  if (state.dirty) return "adopt";\n  return rev',
  ],
  [
    "decide: newer rev not adopted",
    SYNC,
    '  return rev === state.rev ? "none" : "adopt";',
    '  return "none";',
  ],
  [
    "decide: never-synced refused replaced",
    SYNC,
    '  if (state.rev === null) return refusedHere ? "push" : "replace";',
    '  if (state.rev === null) return "replace";',
  ],
  [
    "decide: never-synced refused does nothing",
    SYNC,
    '  if (state.rev === null) return refusedHere ? "push" : "replace";',
    '  if (state.rev === null) return refusedHere ? "none" : "replace";',
  ],
  [
    "read: a rev-only foreign write is a change",
    STORE,
    "    else if (hit) bump(spaceId);",
    "    if (hit) bump(spaceId);",
  ],
  ["read: a removed value is not a change", STORE, "      if (hit) bump(spaceId);\n", ""],
  [
    "refusal memory ignores the page",
    STAGE,
    "          return [...new Set([...stored, ...mine])];",
    "          return stored;",
  ],
  [
    "settle: no push after a refusal",
    SYNC,
    '  return done.sent.includes(versionNow) ? null : "push";',
    "  return null;",
  ],
  [
    "settle: refusal pushes even a sent version",
    SYNC,
    '  return done.sent.includes(versionNow) ? null : "push";',
    '  return "push";',
  ],
  [
    "retry: none on a later page",
    SYNC,
    "    blocks: (layout: TabLayout) => has(layout) && tried.has(hashOfLayout(layout)),",
    "    blocks: (layout: TabLayout) => has(layout),",
  ],
  [
    "retry: every time",
    SYNC,
    "    blocks: (layout: TabLayout) => has(layout) && tried.has(hashOfLayout(layout)),",
    "    blocks: (_layout: TabLayout) => false,",
  ],
  [
    "pull: GET while a PUT is out",
    SYNC,
    "      return;\n    }\n    if (st.getting) return;",
    "      void 0;\n    }\n    if (st.getting) return;",
  ],
  [
    "answer: taken while a PUT is out",
    SYNC,
    "    if (st.stopped || !current()) return;\n    if (flight.count() > 0) {\n      st.pendingPull = eager || st.pendingPull === true;\n      return;\n    }\n    const state",
    "    if (st.stopped || !current()) return;\n    const state",
  ],
  [
    "answer: stale empty answer taken",
    SYNC,
    "      if (sentRev !== state.rev) return pull(eager);\n",
    "",
  ],
  [
    "refusal: older version counts",
    SYNC,
    "          if (sentVer === store.version(spaceId)) refused.add(err, layout);",
    "          refused.add(err, layout);",
  ],
  [
    "pagehide: resends a version on its way",
    SYNC,
    "!state.dirty || refused.blocks(state.layout) || flight.carriesVer(ver)) return;",
    "!state.dirty || refused.blocks(state.layout)) return;",
  ],
  [
    "push: while a PUT is out",
    SYNC,
    "    if (st.stopped || !st.booted || !current() || flight.count() > 0) return;",
    "    if (st.stopped || !st.booted || !current()) return;",
  ],
  [
    "refused: memory of a stopped sync ignored",
    SYNC,
    "  const now = () => [...own, ...(memory?.get() ?? [])];",
    "  const now = () => [...own];",
  ],
  [
    "success forgets every refusal",
    SYNC,
    "      if (!now().includes(hash)) return;\n",
    "      own = [];\n      memory?.set([]);\n      return;\n",
  ],
  [
    "401/403 refuse the document",
    SYNC,
    "  ![401, 403, 408, 429].includes(err.status);",
    "  ![408, 429].includes(err.status);",
  ],
  [
    "no boot guard",
    SYNC,
    "    if (st.stopped || !st.booted || !current() || flight.count() > 0) return;",
    "    if (st.stopped || !current() || flight.count() > 0) return;",
  ],
  ["no debounce", SYNC, "    }, PUSH_DEBOUNCE_MS);", "    }, 0);"],
  [
    "408/429 refused",
    SYNC,
    "  ![401, 403, 408, 429].includes(err.status);",
    "  ![401, 403].includes(err.status);",
  ],
  ["an accepted document stays refused", SYNC, "      own = own.filter((h) => h !== hash);\n", ""],
  [
    "refusal said every time",
    SYNC,
    "      const told = refusedForContent(err) && now().length > 0;",
    "      const told = false;",
  ],
];

const only = process.argv.slice(2);
const [from = 0, to = MUTANTS.length] = (process.env.MUTANTS ?? "")
  .split(":")
  .map((x) => (x === "" ? undefined : Number(x)));
const chosen = MUTANTS.slice(from, to).filter(
  ([name]) => only.length === 0 || only.some((w) => name.includes(w)),
);

// Every anchor once, before anything is touched: the source is the one the mutants were written for.
for (const [name, file, from] of MUTANTS) {
  const n = readFileSync(join(web, file), "utf8").split(from).length - 1;
  if (n !== 1) {
    console.error(
      `"${name}": its text is in ${file} ${n} times (expected once); update the mutant.`,
    );
    process.exit(2);
  }
}

let restore = null;
const putBack = () => {
  if (restore) restore();
  restore = null;
};
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    putBack();
    process.exit(130);
  });
}

const survivors = [];
for (const [name, file, from, to] of chosen) {
  const path = join(web, file);
  const original = readFileSync(path, "utf8");
  restore = () => writeFileSync(path, original);
  writeFileSync(path, original.replace(from, to));
  try {
    const run = spawnSync("pnpm", ["exec", "vitest", "run", ...SUITES], {
      cwd: web,
      encoding: "utf8",
      timeout: TIMEOUT_MS,
    });
    const timedOut = run.error?.code === "ETIMEDOUT";
    const caught = timedOut || run.status !== 0;
    const failing = [...(run.stdout ?? "").matchAll(/^ +× (.+?)(?: \d+ms)?$/gm)].map((m) => m[1]);
    console.log(
      `${caught ? "caught  " : "SURVIVED"} ${name}${timedOut ? " (timed out: a loop)" : ""}`,
    );
    for (const t of failing.slice(0, 3)) console.log(`           by ${t}`);
    if (!caught) survivors.push(name);
  } finally {
    putBack();
  }
}
console.log(`${chosen.length - survivors.length} of ${chosen.length} caught`);
if (survivors.length) {
  console.log(`survivors: ${survivors.join("; ")}`);
  process.exit(1);
}
