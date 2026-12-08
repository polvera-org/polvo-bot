import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  compareVersions,
  PRE_VERSION_RE,
  prereleaseOf,
  updateInfoSchema,
  updateRequestInput,
  updateStatusSchema,
  VERSION_BRANCH_RE,
  versionNewer,
} from "../src/updates.js";

/** The table `polvo`'s `version_newer` is checked against too (scripts/workspace-install.test.mjs). */
const TABLE = JSON.parse(
  readFileSync(new URL("../../../scripts/fixtures/version-order.json", import.meta.url), "utf8"),
) as { cases: { a: string; b: string; newer: boolean }[] };

describe("version order", () => {
  it("agrees with polvo's version_newer on every case of the shared table", () => {
    expect(TABLE.cases.length).toBeGreaterThan(20);
    for (const { a, b, newer } of TABLE.cases) expect([a, b, versionNewer(a, b)]).toEqual([a, b, newer]);
  });

  it("compares: 1 newer, -1 older, 0 neither", () => {
    expect(compareVersions("0.5.0", "0.4.0")).toBe(1);
    expect(compareVersions("0.4.0", "0.5.0")).toBe(-1);
    expect(compareVersions("0.5.0", "0.5.0")).toBe(0);
    // Neither is newer, as polvo reads them: the same.
    expect(compareVersions("1.0.0-rc.01", "1.0.0-rc.1")).toBe(0);
    const sorted = ["0.5.0", "0.4.0", "0.5.0-rc.1", "0.5.0-pre.1287.g3f2a9c1b7d04", "0.5.0-pre.1200.g0a1b2c3d4e5f"].sort(
      compareVersions,
    );
    expect(sorted).toEqual(["0.4.0", "0.5.0-pre.1200.g0a1b2c3d4e5f", "0.5.0-pre.1287.g3f2a9c1b7d04", "0.5.0-rc.1", "0.5.0"]);
  });
});

describe("version names", () => {
  it("takes a version branch, and nothing like one", () => {
    for (const ok of ["v0.5.0", "v1.20.3", "v10.0.0"]) expect(VERSION_BRANCH_RE.test(ok)).toBe(true);
    for (const bad of ["0.5.0", "v0.5", "v0.5.0-rc.1", "v01.5.0", "v0.5.0 ", "voice-fix", "v1.2.3-evil", "main"])
      expect(VERSION_BRANCH_RE.test(bad)).toBe(false);
  });

  it("takes a pre-release version, and reads its parts", () => {
    expect(PRE_VERSION_RE.test("0.5.0-pre.1287.g3f2a9c1b7d04")).toBe(true);
    for (const bad of [
      "0.5.0",
      "0.5.0-rc.1",
      "0.5.0-pre.0.g3f2a9c1b7d04",
      "0.5.0-pre.01.g3f2a9c1b7d04",
      "0.5.0-pre.12.g3f2a9c1b7d0",
      "0.5.0-pre.12.g3F2a9c1b7d04",
      "0.5.0-pre.12.3f2a9c1b7d04",
      "v0.5.0-pre.12.g3f2a9c1b7d04",
    ])
      expect(PRE_VERSION_RE.test(bad)).toBe(false);
    expect(prereleaseOf("0.5.0-pre.1287.g3f2a9c1b7d04")).toEqual({
      branch: "v0.5.0",
      n: 1287,
      sha: "3f2a9c1b7d04",
    });
    expect(prereleaseOf("0.5.0")).toBeNull();
  });
});

describe("update request", () => {
  it("takes a release version or a branch and a 12-character commit", () => {
    expect(updateRequestInput.parse({ kind: "release", version: "0.5.0" })).toEqual({ kind: "release", version: "0.5.0" });
    expect(updateRequestInput.parse({ kind: "release", version: "0.5.0-rc.1" }).kind).toBe("release");
    expect(updateRequestInput.parse({ kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04" })).toEqual({
      kind: "prerelease",
      branch: "v0.5.0",
      sha: "3f2a9c1b7d04",
    });
  });

  it("refuses anything else", () => {
    for (const bad of [
      { kind: "release" },
      { kind: "release", version: "0.5.0-pre.1287.g3f2a9c1b7d04" },
      { kind: "release", version: "latest" },
      { kind: "release", version: "0.5.0\nkind=prerelease" },
      { kind: "release", version: `0.5.0-${"a".repeat(64)}` },
      { kind: "prerelease", branch: "v0.5.0" },
      { kind: "prerelease", branch: "dev", sha: "3f2a9c1b7d04" },
      { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1" },
      { kind: "prerelease", branch: "v0.5.0", sha: "3F2A9C1B7D04" },
      { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04\n" },
      { kind: "upgrade", version: "0.5.0" },
      // Nothing beyond the fields: never a URL, repository or digest.
      { kind: "prerelease", branch: "v0.5.0", sha: "3f2a9c1b7d04", url: "https://evil.test" },
      { kind: "release", version: "0.5.0", digest: "sha256:00" },
    ])
      expect(updateRequestInput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe("update status", () => {
  const status = {
    schema: 1,
    id: "0b8f0e6e-3c1a-4b5e-9a57-1b2c3d4e5f60",
    kind: "prerelease",
    state: "running",
    step: "pull",
    from: "0.4.0",
    to: "0.5.0-pre.1287.g3f2a9c1b7d04",
    branch: "v0.5.0",
    sha: "3f2a9c1b7d04",
    backup: "pre-upgrade-0.4.0-to-0.5.0-pre.1287.g3f2a9c1b7d04-20261207T101500Z.tar",
    verified: true,
    message: "One sentence for a person.",
    log: ["last", "40", "lines"],
    exitCode: null,
    startedAt: "2026-12-07T10:15:00Z",
    updatedAt: "2026-12-07T10:16:10Z",
    finishedAt: null,
  };

  it("reads the helper's status.json as the design writes it", () => {
    expect(updateStatusSchema.parse(status)).toEqual(status);
  });

  it("reads the helper's refusal of a request it could not parse: no id, no kind", () => {
    // deploy/workspace/polvo status_write, after parse_request fails (R_id and R_kind empty).
    const refused = {
      ...status,
      id: null,
      kind: null,
      state: "refused",
      step: "done",
      to: null,
      branch: null,
      sha: null,
      backup: null,
      verified: null,
      message: "The update request was refused: it is not one this server accepts. Nothing was changed.",
      log: [],
      exitCode: 1,
      finishedAt: "2026-12-07T10:15:01Z",
    };
    expect(updateStatusSchema.parse(refused)).toEqual(refused);
  });

  it("refuses a state, step or schema it does not know", () => {
    expect(updateStatusSchema.safeParse({ ...status, state: "exploded" }).success).toBe(false);
    expect(updateStatusSchema.safeParse({ ...status, step: "dance" }).success).toBe(false);
    expect(updateStatusSchema.safeParse({ ...status, schema: 2 }).success).toBe(false);
  });

  it("is the job of the page's info", () => {
    const info = {
      running: { version: "0.4.0", build: null, channel: "release", branch: null },
      helper: "available",
      release: { newest: { version: "0.5.0", publishedAt: "2026-12-07T10:15:00Z", url: "https://example.test/r" }, newer: true },
      job: status,
      request: null,
      checkedAt: "2026-12-07T10:16:10Z",
    };
    expect(updateInfoSchema.parse(info)).toEqual(info);
  });
});
