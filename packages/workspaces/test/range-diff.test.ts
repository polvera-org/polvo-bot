// PR proposals (design 2.7, review M2): a proposal's "View changes" reads its pinned `base..tip`
// from the mirror: the numbers and a patch per file, sensitive files listed and never shown, only
// between two commits, and capped like the chat's diff.
import { mkdirSync, writeFileSync } from "node:fs";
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

describe("a pinned range's diff", () => {
  test("lists what the range changes, a patch per file, and hides sensitive files", async () => {
    const c = await newCheckout(f);
    write(c.checkoutPath, "notes/one.md", "one\n");
    write(c.checkoutPath, ".env", "TOKEN=hunter2\n");
    const first = await save(c, "docs: one");
    write(c.checkoutPath, "notes/two.md", "two\nlines\n");
    const tip = await save(c, "docs: two");

    const d = await f.ws.rangeDiff({ mirrorPath: c.mirrorPath, base: c.baseSha, tip });
    expect(d.truncated).toBe(false);
    const byPath = new Map(d.patches.map((p) => [p.path, p]));
    expect(d.stat.files.map((x) => [x.path, x.status, x.ins])).toEqual(
      expect.arrayContaining([
        ["notes/one.md", "A", 1],
        ["notes/two.md", "A", 2],
      ]),
    );
    expect(byPath.get("notes/two.md")!.patch).toContain("+lines");
    // A sensitive file the agent committed is listed with no content.
    const env = d.stat.files.find((x) => x.path === ".env");
    if (env) {
      expect(env.hidden).toBe(true);
      expect(byPath.get(".env")).toMatchObject({ patch: null, hidden: true });
    }
    expect(JSON.stringify(d)).not.toContain("hunter2");

    // Only that range: from the first commit, only the second file.
    const later = await f.ws.rangeDiff({ mirrorPath: c.mirrorPath, base: first, tip });
    expect(later.stat.files.map((x) => x.path)).toEqual(["notes/two.md"]);
  });

  test("only between two commits", async () => {
    const c = await newCheckout(f);
    await expect(
      f.ws.rangeDiff({ mirrorPath: c.mirrorPath, base: "main", tip: c.baseSha }),
    ).rejects.toMatchObject({ code: "refused" });
    await expect(
      f.ws.rangeDiff({ mirrorPath: c.mirrorPath, base: c.baseSha, tip: c.branch }),
    ).rejects.toMatchObject({ code: "refused" });
  });

  test("a patch over the cap is left out and the diff says it was cut", async () => {
    const small = createWorkspaces({
      dataDir: f.data,
      maxPatchBytes: 400,
      allowLocalRemotes: true,
    });
    const c = await newCheckout(f);
    write(c.checkoutPath, "big.md", `${"x".repeat(2000)}\n`);
    write(c.checkoutPath, "small.md", "s\n");
    const tip = await save(c);
    const d = await small.rangeDiff({ mirrorPath: c.mirrorPath, base: c.baseSha, tip });
    expect(d.truncated).toBe(true);
    expect(d.patches.find((p) => p.path === "big.md")).toMatchObject({
      patch: null,
      truncated: true,
    });
    expect(d.patches.find((p) => p.path === "small.md")!.patch).toContain("+s");
  });
});
