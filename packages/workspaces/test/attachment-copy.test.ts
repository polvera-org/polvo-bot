// The agent's copy of an uploaded file written as the run user (#718): `tee` through the launcher,
// the bytes streamed on its stdin and its echo dropped, so a large file is never held whole.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { createLocalLauncher } from "@polvo/kernel/harness";
import { afterAll, describe, expect, test } from "vitest";

import { createWorkspaces } from "../src/index.js";

const temps: string[] = [];
afterAll(() => {
  for (const t of temps) rmSync(t, { recursive: true, force: true });
});

/** A stand-in `setpriv` that logs its call and runs the command as this user. */
function setup() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-attachment-copy-")));
  temps.push(root);
  const data = path.join(root, "data");
  mkdirSync(path.join(data, "scratch", "s1"), { recursive: true });
  const log = path.join(root, "setpriv.log");
  const fake = path.join(root, "setpriv");
  writeFileSync(
    fake,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> '${log}'`,
      'while [ "$1" != "--" ]; do shift; done; shift',
      'exec "$@"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const ws = createWorkspaces({
    dataDir: data,
    launcher: createLocalLauncher({ bins: { setpriv: fake } }),
  });
  return { folder: path.join(data, "scratch", "s1"), ws, calls: () => readFileSync(log, "utf8") };
}

describe.skipIf(process.platform !== "linux")("saveAttachment as the run user", () => {
  test("streams 66 MB of arbitrary bytes through tee, byte for byte (past the 64 MB stdout cap: the echo is dropped)", async () => {
    const { folder, ws, calls } = setup();
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 31 + 7) & 0xff;
    const count = 66;
    const want = createHash("sha256");
    for (let i = 0; i < count; i++) want.update(chunk);
    const id = "2a9c4c1e-5b0a-4c55-9a51-3b0d7e1a2b3c";
    const saved = await ws.saveAttachment({
      path: folder,
      id,
      name: "archive.tar.zst",
      bytes: chunk.length * count,
      open: () =>
        Promise.resolve(
          Readable.from(
            (function* () {
              for (let i = 0; i < count; i++) yield chunk;
            })(),
          ),
        ),
      runAs: { uid: 61999, gid: 61999 },
    });
    expect(saved).toEqual({ relPath: `.polvo/attachments/${id}/archive.tar.zst`, written: true });
    const got = readFileSync(path.join(folder, saved.relPath));
    expect(got.length).toBe(chunk.length * count);
    expect(createHash("sha256").update(got).digest("hex")).toBe(want.digest("hex"));
    expect(calls()).toMatch(/--reuid=61999 .*\/usr\/bin\/tee -- .*archive\.tar\.zst/);
  });
});
