// The fix guard (#256) reads what a fix branch changes as one zero-context patch, against the
// commit the branch started from, with moves shown as renames and the size capped.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createWorkspaces } from "../src/index.js";
import type { CheckoutRef } from "../src/index.js";
import { OWNER, makeFixture, newCheckout, type Fixture } from "./helpers.js";

let f: Fixture;
beforeAll(() => {
  f = makeFixture();
});
afterAll(() => f.cleanup());

const write = (root: string, rel: string, body: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), body);
};
const save = async (c: CheckoutRef, message = "work") =>
  (await f.ws.commit(c, { message, author: OWNER })).sha!;

describe("a branch's patch", () => {
  test("is the branch against its base, zero context, moves as renames", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "src/keep.ts", "export const k = 1;\nexport const j = 2;\n");
    // The patch starts from the commit the branch started from: here, the setup commit.
    const ref = { ...c, baseSha: await save(c, "setup") };
    write(c.checkoutPath, "src/keep.ts", "export const k = 1;\nexport const j = 3;\n");
    renameSync(
      path.join(c.checkoutPath, "src", "app.ts"),
      path.join(c.checkoutPath, "src", "moved.ts"),
    );
    await save(c, "fix");

    const { patch, truncated } = await f.ws.branchPatch(ref);
    expect(truncated).toBe(false);
    expect(patch).toContain("rename from src/app.ts");
    expect(patch).toContain("rename to src/moved.ts");
    expect(patch).toContain("+export const j = 3;");
    // -U0: the unchanged line beside the change is not shown.
    expect(patch).not.toContain("\n export const k = 1;");
  });

  test("is cut at the diff cap and says so", async () => {
    const small = createWorkspaces({ dataDir: f.data, maxDiffBytes: 300, allowLocalRemotes: true });
    const c = await newCheckout(f);
    write(c.checkoutPath, "big.md", `${"x\n".repeat(1000)}`);
    await save(c);
    const out = await small.branchPatch(c);
    expect(out.truncated).toBe(true);
    expect(Buffer.byteLength(out.patch)).toBeLessThanOrEqual(300);
  });
});
