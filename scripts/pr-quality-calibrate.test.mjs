import assert from "node:assert/strict";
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
  assert.throws(() => parseLabels([...rows, ...rows], [{ id: "A1" }]));
  assert.throws(() => parseLabels([{ ...rows[0], tests: 5 }], [{ id: "A1" }]));
});
