// Review N1: a folder the harness user can write is emptied by that user, then the host removes
// what is left with `find -delete` (fd-relative, no link followed) and the folder with `rmdir`.
// Never a path-based recursive delete by the host. Two uids cannot be had here: a stand-in for
// setpriv records each command the harness user is given and runs it as this user.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NO_USERNS, PYTHON_BIN, createLocalLauncher } from "@polvo/kernel/harness";
import { afterEach, describe, expect, test } from "vitest";

import { createWorkspaces } from "../src/index.js";

const RUN_AS = { uid: 61001, gid: 61001 };
const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) {
    // A folder a test left unreadable must be opened again to be removed.
    try {
      chmodSync(path.join(t, "data", "tree", "locked"), 0o700);
    } catch {
      /* not made */
    }
    rmSync(t, { recursive: true, force: true });
  }
});

/** A data folder, a setpriv stand-in that logs its arguments, and the workspaces over them. */
function setup(o: { runUserDoesNothing?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "polvo-remove-tree-")));
  temps.push(root);
  const data = path.join(root, "data");
  mkdirSync(data);
  const log = path.join(root, "setpriv.log");
  const fake = path.join(root, "setpriv");
  writeFileSync(
    fake,
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> '${log}'`,
      'while [ "$1" != "--" ]; do shift; done; shift',
      o.runUserDoesNothing ? "exit 0" : 'exec "$@"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const ws = createWorkspaces({ dataDir: data, launcher: createLocalLauncher({ bins: { setpriv: fake } }) });
  const calls = () =>
    existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
  return { root, data, ws, calls };
}

describe("removeDirectory with a harness user", () => {
  test("the run user empties it, links are removed as links, and the folder is gone", async () => {
    const { root, data, ws, calls } = setup();
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep"), "host's");
    const tree = path.join(data, "tree");
    mkdirSync(path.join(tree, "a", "b"), { recursive: true });
    writeFileSync(path.join(tree, "a", "b", "f"), "x");
    symlinkSync(outside, path.join(tree, "a", "to-outside"));
    symlinkSync(outside, path.join(tree, "a", "b", "c"));

    await ws.removeDirectory({ path: tree, runAs: RUN_AS });

    expect(existsSync(tree)).toBe(false);
    expect(readFileSync(path.join(outside, "keep"), "utf8")).toBe("host's");
    // Each command behind NO_USERNS (review M1): no user namespace for the run user's child.
    const noUserns = `${PYTHON_BIN} ${NO_USERNS.join(" ")} `;
    const as = calls().map((c) => c.slice(c.indexOf("-- ") + 3));
    expect(as.every((c) => c.startsWith(noUserns))).toBe(true);
    as.forEach((c, i) => (as[i] = c.slice(noUserns.length)));
    expect(as).toEqual([
      `/bin/chmod -R u+rwX -- ${tree}`,
      `/usr/bin/find -P ${tree} -xdev -mindepth 1 -delete`,
    ]);
    expect(calls().every((c) => c.startsWith("--reuid=61001 --regid=61001 "))).toBe(true);
  });

  test("what neither can remove stays, untouched, and the call says so", async () => {
    // The run user removes nothing (a process of its keeps writing), and one folder cannot be
    // read: the host's walk leaves it, and `rmdir` refuses the folder rather than recursing.
    const { data, ws } = setup({ runUserDoesNothing: true });
    const tree = path.join(data, "tree");
    mkdirSync(path.join(tree, "locked"), { recursive: true });
    writeFileSync(path.join(tree, "locked", "f"), "x");
    writeFileSync(path.join(tree, "loose"), "x");
    chmodSync(path.join(tree, "locked"), 0o300);

    await expect(ws.removeDirectory({ path: tree, runAs: RUN_AS })).rejects.toMatchObject({
      code: "conflict",
    });
    chmodSync(path.join(tree, "locked"), 0o700);
    expect(readFileSync(path.join(tree, "locked", "f"), "utf8")).toBe("x");
    // The host's own pass still removed what it could.
    expect(existsSync(path.join(tree, "loose"))).toBe(false);
  });

  test("a link in the folder's place is removed as a link", async () => {
    const { root, data, ws, calls } = setup();
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep"), "host's");
    symlinkSync(outside, path.join(data, "tree"));
    await ws.removeDirectory({ path: path.join(data, "tree"), runAs: RUN_AS });
    expect(existsSync(path.join(data, "tree"))).toBe(false);
    expect(readFileSync(path.join(outside, "keep"), "utf8")).toBe("host's");
    expect(calls()).toEqual([]);
  });
});
