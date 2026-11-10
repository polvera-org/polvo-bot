// The `current` link under concurrent swaps. On macOS `readlink` racing a rename() over the link
// sometimes answers EINVAL; the page server then said "Not published" for a live page.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readLinkSafe, symlinkSwap } from "../src/fsafe.js";

describe("readLinkSafe", () => {
  it("never misses a link while symlinkSwap replaces it", async () => {
    const root = await mkdtemp(join(tmpdir(), "polvo-swap-"));
    try {
      await mkdir(join(root, "deploys"));
      await symlinkSwap(root, "current", "deploys/a");
      let stop = false;
      let reads = 0;
      const missed: (string | null)[] = [];
      const writer = (async () => {
        for (let i = 0; i < 3000; i++) await symlinkSwap(root, "current", i % 2 ? "deploys/a" : "deploys/b");
        stop = true;
      })();
      const readers = Array.from({ length: 4 }, async () => {
        while (!stop) {
          reads++;
          const t = await readLinkSafe(root, "current");
          if (t !== "deploys/a" && t !== "deploys/b") missed.push(t);
        }
      });
      await Promise.all([writer, ...readers]);
      expect(reads).toBeGreaterThan(1000);
      expect(missed).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("is null for a missing path and for a file that is not a link", async () => {
    const root = await mkdtemp(join(tmpdir(), "polvo-swap-"));
    try {
      expect(await readLinkSafe(root, "current")).toBeNull();
      await writeFile(join(root, "current"), "x");
      expect(await readLinkSafe(root, "current")).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
