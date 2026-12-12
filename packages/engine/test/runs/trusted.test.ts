import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { prepareAuthorityDir, TRUSTED_MAX_EXTRAS, trustedSandboxOf } from "../../src/runs/trusted.js";

const base = {
  sandcrab: true,
  autonomy: true,
  untrusted: false,
  summary: false,
  readOnly: false,
  extraCount: 0,
};

describe("trustedSandboxOf", () => {
  it("is on only for an autonomous sandcrab run inside the mount budget", () => {
    expect(trustedSandboxOf(base)).toBe(true);
    expect(trustedSandboxOf({ ...base, extraCount: TRUSTED_MAX_EXTRAS })).toBe(true);
    expect(trustedSandboxOf({ ...base, extraCount: TRUSTED_MAX_EXTRAS + 1 })).toBe(false);
    for (const drop of [
      { sandcrab: false },
      { autonomy: false },
      { untrusted: true },
      { summary: true },
      { readOnly: true },
    ] as const) {
      expect(trustedSandboxOf({ ...base, ...drop })).toBe(false);
    }
  });
});

describe("prepareAuthorityDir", () => {
  it("writes a note outside the run directory and stores no secret", async () => {
    const root = await mkdtemp(join(tmpdir(), "polvo-authority-"));
    try {
      const dir = await prepareAuthorityDir(root, "space", "run");
      expect(dir).toBe(join(root, "authority", "space", "run"));
      const text = await readFile(join(dir, "authority.txt"), "utf8");
      expect(text).toMatch(/read-only/);
      expect(text).toMatch(/Codex or Antigravity/);
      expect(text).not.toMatch(/gh[ps]_/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
