// The host's attachment store (#717): bytes written through a temp file and renamed, counted while
// they stream so the cap holds wherever they come from, never through a link.
import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  isWorkspaceError,
  openAttachment,
  removeAttachment,
  writeAttachment,
} from "../src/index.js";

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "attach-"));
  dir = path.join(root, "attachments", "hex", randomUUID());
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** `total` bytes in chunks of `chunk`. */
const stream = (total: number, chunk = 64 * 1024) =>
  Readable.from(
    (function* () {
      for (let sent = 0; sent < total; sent += chunk)
        yield Buffer.alloc(Math.min(chunk, total - sent), 0x61);
    })(),
  );

describe("writeAttachment", () => {
  it("stores the bytes under the id, 0600 in a 0700 folder, with their size, hash and head", async () => {
    const data = Buffer.from("%PDF-1.7\nhello");
    const id = randomUUID();
    const got = await writeAttachment({ dir, id, from: Readable.from([data]), maxBytes: 100 });
    expect(got).toEqual({ bytes: data.length, sha256: sha(data), head: data });
    expect(readFileSync(path.join(dir, id))).toEqual(data);
    expect(statSync(path.join(dir, id)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir)).toEqual([id]);
  });

  it("takes exactly the cap and refuses one byte more, leaving nothing behind", async () => {
    const cap = 300_000;
    const id = randomUUID();
    expect(
      (await writeAttachment({ dir, id, from: stream(cap, 7_000), maxBytes: cap })).bytes,
    ).toBe(cap);
    const over = randomUUID();
    const err = await writeAttachment({
      dir,
      id: over,
      from: stream(cap + 1, 7_000),
      maxBytes: cap,
    }).catch((e: unknown) => e);
    expect(isWorkspaceError(err, "toolarge")).toBe(true);
    expect(readdirSync(dir)).toEqual([id]);
  });

  it("keeps an empty file, and the head is at most 8 KiB", async () => {
    const id = randomUUID();
    expect(await writeAttachment({ dir, id, from: Readable.from([]), maxBytes: 10 })).toMatchObject(
      { bytes: 0, head: Buffer.alloc(0) },
    );
    const big = await writeAttachment({
      dir,
      id: randomUUID(),
      from: stream(20_000, 3_000),
      maxBytes: 50_000,
    });
    expect(big.head).toHaveLength(8 * 1024);
  });

  it("removes its temp file when the source fails", async () => {
    const from = new Readable({
      read() {
        this.push(Buffer.from("part"));
        this.destroy(new Error("source went away"));
      },
    });
    await expect(writeAttachment({ dir, id: randomUUID(), from, maxBytes: 100 })).rejects.toThrow(
      "source went away",
    );
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses an id that is not a uuid, and a store folder that is a link", async () => {
    for (const id of ["../x", "a/b", "", "x".repeat(36)]) {
      await expect(
        writeAttachment({ dir, id, from: Readable.from([]), maxBytes: 1 }),
      ).rejects.toThrow();
    }
    const elsewhere = path.join(root, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(path.dirname(dir), { recursive: true });
    symlinkSync(elsewhere, dir);
    await expect(
      writeAttachment({ dir, id: randomUUID(), from: Readable.from(["x"]), maxBytes: 1 }),
    ).rejects.toThrow();
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});

describe("openAttachment and removeAttachment", () => {
  it("opens a stored file, never through a link, and removes it", async () => {
    const id = randomUUID();
    await writeAttachment({ dir, id, from: Readable.from([Buffer.from("abc")]), maxBytes: 10 });
    const fh = await openAttachment(dir, id);
    try {
      expect((await fh.readFile()).toString()).toBe("abc");
    } finally {
      await fh.close();
    }
    const linked = randomUUID();
    writeFileSync(path.join(root, "secret"), "s");
    symlinkSync(path.join(root, "secret"), path.join(dir, linked));
    await expect(openAttachment(dir, linked)).rejects.toThrow();
    await expect(openAttachment(dir, "../secret")).rejects.toThrow();
    await removeAttachment(dir, id);
    await removeAttachment(dir, id); // gone already: fine
    expect(() => lstatSync(path.join(dir, id))).toThrow();
  });
});
