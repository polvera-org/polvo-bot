import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { exists, isErrno, sha256Hex } from "../src/node.js";

describe("exists", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "polvo-base-"));
    await writeFile(join(dir, "file"), "x");
    await symlink(join(dir, "nowhere"), join(dir, "dangling"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("finds files and folders, and not missing paths", async () => {
    expect(await exists(join(dir, "file"))).toBe(true);
    expect(await exists(dir)).toBe(true);
    expect(await exists(join(dir, "missing"))).toBe(false);
    expect(await exists(join(dir, "file", "under-a-file"))).toBe(false);
  });

  it("counts a dangling link, unless asked to follow it", async () => {
    expect(await exists(join(dir, "dangling"))).toBe(true);
    expect(await exists(join(dir, "dangling"), { follow: true })).toBe(false);
  });
});

describe("isErrno", () => {
  const enoent = Object.assign(new Error("no such file"), { code: "ENOENT" });

  it("matches a system error, or one of the given codes", () => {
    expect(isErrno(enoent)).toBe(true);
    expect(isErrno(enoent, "ENOENT")).toBe(true);
    expect(isErrno(enoent, "EACCES", "ENOENT")).toBe(true);
    expect(isErrno(enoent, "EACCES")).toBe(false);
  });

  it("rejects values that are not errors with a string code", () => {
    expect(isErrno(new Error("plain"))).toBe(false);
    expect(isErrno({ code: "ENOENT" }, "ENOENT")).toBe(false);
    expect(isErrno(Object.assign(new Error("n"), { code: 2 }))).toBe(false);
    expect(isErrno(null)).toBe(false);
  });
});

describe("sha256Hex", () => {
  it("hashes strings and bytes the same way", () => {
    const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(sha256Hex("abc")).toBe(abc);
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe(abc);
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
});
