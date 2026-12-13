import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { agreement, parseLabels } from "./pr-quality-calibrate.mjs";

test("reports weighted agreement, signed bias and order sensitivity", () => {
  assert.deepEqual(agreement([1, 2, 3, 4], [1, 3, 3, 2], [1, 3, 4, 2]), {
    kappa: 1 / 3,
    exactPct: 50,
    withinOnePct: 75,
    catastrophicMisses: 1,
    meanBias: -0.25,
    confusion: [
      [1, 0, 0, 0],
      [0, 0, 1, 0],
      [0, 0, 1, 0],
      [0, 1, 0, 0],
    ],
    flipRate: 0.25,
  });
});

test("requires exactly one complete label for each snapshot", () => {
  const rows = [{ id: "A1", correctness_scope: 1, simplicity: 2, tests: 4, note: "" }];
  assert.deepEqual(parseLabels(rows, [{ id: "A1" }]).get("A1"), rows[0]);
  assert.throws(() => parseLabels([], [{ id: "A1" }]));
  assert.throws(() => parseLabels([...rows, ...rows], [{ id: "A1" }]));
  assert.throws(() => parseLabels([{ ...rows[0], tests: 5 }], [{ id: "A1" }]));
});

const calibrationScript = fileURLToPath(new URL("./pr-quality-calibrate.mjs", import.meta.url));

function runCalibration(t, set, ratings, { swapOrder = true, substituteJudge = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "quality-calibration-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const labels = set.map(({ id }, index) => ({
    id,
    correctness_scope: ratings.human[index],
    simplicity: ratings.human[index],
    tests: ratings.human[index],
    note: "Synthetic rating",
  }));
  for (const [name, data] of Object.entries({ set, labels })) {
    writeFileSync(path.join(dir, name), JSON.stringify(data));
  }
  const judgeSource = `
      import assert from "node:assert/strict";
      import { readFileSync } from "node:fs";
      const ratings = JSON.parse(readFileSync(process.env.TEST_RATINGS, "utf8"));
      export const loadQualityInput = ({ id }) => id;
      export const qualityRunner = () => async (id, { swapOrder, spentMicrousd } = {}) => {
        assert.equal(spentMicrousd, swapOrder ? 7 : undefined);
        process.stderr.write("stub scored " + id + "\\n");
        const index = ratings.ids.indexOf(id);
        const level = ratings.judge[index];
        const testLevel = swapOrder ? ratings.swapped[index] : level;
        return {
          costMicrousd: 7,
          scores: {
            dimensions: {
              correctness_scope: { level },
              simplicity: { level },
              tests: { level: testLevel },
            },
          },
        };
      };
  `;
  const preload = `
    import assert from "node:assert/strict";
    import { execFileSync } from "node:child_process";
    import { registerHooks } from "node:module";
    const url = ${JSON.stringify("data:text/javascript," + encodeURIComponent(judgeSource))};
    assert.equal(process.permission.has("child"), false);
    assert.equal(process.permission.has("net"), false);
    if (!${substituteJudge}) {
      assert.throws(() => execFileSync(process.execPath, ["-e", ""]), {
        code: "ERR_ACCESS_DENIED",
      });
      await assert.rejects(fetch("http://127.0.0.1:65534"), (error) =>
        error.cause?.code === "ERR_ACCESS_DENIED"
      );
      process.stderr.write("child process and fetch denied\\n");
    }
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (${substituteJudge} && specifier === "./pr-quality-judge.mjs") {
          return { shortCircuit: true, url };
        }
        return nextResolve(specifier, context);
      },
    });
  `;
  writeFileSync(
    path.join(dir, "ratings"),
    JSON.stringify({ ...ratings, ids: set.map(({ id }) => id) }),
  );
  // Keep the real judge module outside the file allowlist even if the import hook misses.
  const readableFiles = [
    calibrationScript,
    ...["set", "labels", "ratings"].map((name) => path.join(dir, name)),
  ];
  return spawnSync(
    process.execPath,
    [
      "--permission",
      ...readableFiles.map((file) => `--allow-fs-read=${file}`),
      "--import",
      "data:text/javascript," + encodeURIComponent(preload),
      calibrationScript,
      "--set",
      path.join(dir, "set"),
      "--labels",
      path.join(dir, "labels"),
      ...(swapOrder ? ["--swap-order"] : []),
    ],
    {
      encoding: "utf8",
      env: { OPENROUTER_API_KEY: "offline-placeholder", TEST_RATINGS: path.join(dir, "ratings") },
    },
  );
}

const syntheticSet = Array.from({ length: 40 }, (_, index) => ({
  id: `S${index}`,
  kind: [1, 20].includes(index) ? "pre_fix" : "merged",
}));
const human = syntheticSet.map((_, index) => (index < 13 ? 1 : 2));

test("requires order swapping before calling the judge", (t) => {
  const result = runCalibration(t, syntheticSet, { human, judge: human }, { swapOrder: false });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /stub scored/);
  assert.match(result.stderr, /--swap-order/);
});

function pinnedSet() {
  return JSON.parse(
    readFileSync(new URL("fixtures/quality-calibration-set.json", import.meta.url), "utf8"),
  );
}

test("a missed judge substitution fails closed", (t) => {
  const set = pinnedSet();
  const ratings = set.map((_, index) => (index % 4) + 1);
  const result = runCalibration(
    t,
    set,
    { human: ratings, judge: ratings, swapped: ratings },
    { substituteJudge: false },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /child process and fetch denied/);
  assert.match(result.stderr, /ERR_ACCESS_DENIED/);
  assert.match(result.stderr, /pr-quality-judge\.mjs/);
  assert.doesNotMatch(result.stderr, /stub scored/);
});

test("the pinned 10 merged and 5 pre-fix snapshots pass with two swaps but fail with three", (t) => {
  const set = pinnedSet();
  assert.equal(new Set(set.map(({ id }) => id)).size, 15);
  assert.equal(set.filter(({ kind }) => kind === "merged").length, 10);
  assert.equal(set.filter(({ kind }) => kind === "pre_fix").length, 5);
  for (const { base, head } of set) {
    assert.match(base, /^[a-f0-9]{40}$/);
    assert.match(head, /^[a-f0-9]{40}$/);
    assert.notEqual(base, head);
  }
  const ratings = set.map((_, index) => (index % 4) + 1);
  for (const flips of [2, 3]) {
    const swapped = ratings.map((level, index) => (index < flips ? (level % 4) + 1 : level));
    const result = runCalibration(t, set, { human: ratings, judge: ratings, swapped });
    const report = JSON.parse(result.stdout);
    assert.equal(report.samples.length, 15);
    assert.equal(report.costMicrousd, 30 * 7);
    assert.equal(report.metrics.tests.flipRate, flips / 15);
    assert.equal(report.metrics.tests.passed, flips === 2);
    assert.equal(report.metrics.correctness_scope.passed, true);
    assert.equal(report.metrics.simplicity.passed, true);
    assert.equal(report.passed, flips === 2);
    assert.equal(result.status, flips === 2 ? 0 : 1);
  }
});

test("weighted kappa accepts exactly 0.65 and rejects lower agreement", (t) => {
  const judge = human.map((_, index) => (index < 20 ? 1 : 2));
  for (const lower of [false, true]) {
    const ratings = [...judge];
    if (lower) ratings[0] = 2;
    const result = runCalibration(t, syntheticSet, { human, judge: ratings, swapped: ratings });
    const { metrics, passed } = JSON.parse(result.stdout);
    assert.equal(metrics.tests.kappa, lower ? 466 / 786 : 0.65);
    assert.equal(metrics.tests.withinOnePct, 100);
    assert.deepEqual(metrics.tests.preFixLevels, [1, 2]);
    assert.equal(passed, !lower);
    assert.equal(result.status, lower ? 1 : 0);
  }
});

test("the swap threshold rejects exactly 15 percent", (t) => {
  const swapped = human.map((level, index) => (index < 6 ? 3 - level : level));
  const result = runCalibration(t, syntheticSet, { human, judge: human, swapped });
  const { metrics, passed } = JSON.parse(result.stdout);
  assert.equal(metrics.tests.flipRate, 0.15);
  assert.equal(metrics.tests.passed, false);
  assert.equal(passed, false);
  assert.equal(result.status, 1);
});

test("even one two-level miss fails despite within-one agreement over 95 percent", (t) => {
  for (const misses of [1, 2, 3]) {
    const missedIndices = [0, 2, 3].slice(0, misses);
    const judge = human.map((level, index) => (missedIndices.includes(index) ? 3 : level));
    const result = runCalibration(t, syntheticSet, { human, judge, swapped: judge });
    const { metrics, passed } = JSON.parse(result.stdout);
    assert.equal(metrics.tests.withinOnePct, 100 - 2.5 * misses);
    assert.equal(metrics.tests.catastrophicMisses, misses);
    assert.ok(metrics.tests.kappa >= 0.65);
    assert.equal(passed, false);
    assert.equal(result.status, 1);
  }
});

test("pre-fix predictions must contain both 1 and 2", (t) => {
  for (const level of [1, 2]) {
    const ratings = [...human];
    ratings[1] = ratings[20] = level;
    const result = runCalibration(t, syntheticSet, { human: ratings, judge: ratings, swapped: ratings });
    const { metrics, passed } = JSON.parse(result.stdout);
    assert.deepEqual(metrics.tests.preFixLevels, [level]);
    assert.equal(metrics.tests.kappa, 1);
    assert.equal(passed, false);
    assert.equal(result.status, 1);
  }
});
