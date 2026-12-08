// The browser kit of @polvo/kernel/testing (#371): the PNG reader against pictures written here with
// every row filter, the page server, and the command against a stand-in `agent-browser`.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { afterAll, describe, expect, it } from "vitest";

import {
  BROWSER_PAGE_RGB,
  BROWSER_PAGE_TITLE,
  browserCommands,
  readPng,
  serveTestPage,
  shareOf,
} from "../src/testing/index.js";

const dir = mkdtempSync(join(tmpdir(), "polvo-browser-kit-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, data, Buffer.alloc(4)]); // the reader does not check CRCs
}

/** Encodes `pixels` (rows of RGB or RGBA tuples) with row `y` filtered by `filters[y % n]`. */
function png(
  pixels: number[][][],
  filters: number[],
  channels: 3 | 4 = 3,
  depth = 8,
  interlace = 0,
): Buffer {
  const width = pixels[0]!.length;
  const stride = width * channels;
  const rows = pixels.map((r) => r.flat());
  const raw: number[] = [];
  rows.forEach((row, y) => {
    const f = filters[y % filters.length]!;
    raw.push(f);
    row.forEach((x, i) => {
      const a = i >= channels ? row[i - channels]! : 0;
      const b = y > 0 ? rows[y - 1]![i]! : 0;
      const c = i >= channels && y > 0 ? rows[y - 1]![i - channels]! : 0;
      const p = a + b - c;
      const paeth =
        Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c)
          ? a
          : Math.abs(p - b) <= Math.abs(p - c)
            ? b
            : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][f]!;
      raw.push((x - pred) & 0xff);
    });
    expect(row.length).toBe(stride);
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(pixels.length, 4);
  ihdr[8] = depth;
  ihdr[9] = channels === 3 ? 2 : 6;
  ihdr[12] = interlace;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.from(raw))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A 7x5 picture whose every pixel differs from its neighbours. */
const picture = (channels: 3 | 4) =>
  Array.from({ length: 5 }, (_, y) =>
    Array.from({ length: 7 }, (_, x) =>
      [(x * 37 + y * 11) & 0xff, (x * 5 + y * 91) & 0xff, (x * y * 13 + 200) & 0xff, 255].slice(
        0,
        channels,
      ),
    ),
  );

function file(name: string, data: Buffer): string {
  const path = join(dir, name);
  writeFileSync(path, data);
  return path;
}

describe("readPng", () => {
  it.each([3, 4] as const)(
    "reads every pixel through all five row filters (%i channels)",
    (channels) => {
      const pixels = picture(channels);
      const read = readPng(file(`p${channels}.png`, png(pixels, [0, 1, 2, 3, 4], channels)));
      expect([read.width, read.height]).toEqual([7, 5]);
      for (let y = 0; y < 5; y++)
        for (let x = 0; x < 7; x++) expect(read.rgb(x, y)).toEqual(pixels[y]![x]!.slice(0, 3));
    },
  );

  it("refuses what it cannot read: not a PNG, 16-bit, interlaced, an unknown filter", () => {
    const pixels = picture(3);
    expect(() => readPng(file("x.txt", Buffer.from("hello")))).toThrow(/not a PNG/);
    expect(() => readPng(file("d16.png", png(pixels, [0], 3, 16)))).toThrow(/only 8-bit/);
    expect(() => readPng(file("i.png", png(pixels, [0], 3, 8, 1)))).toThrow(/not interlaced/);
    expect(() => readPng(file("f.png", png(pixels, [5])))).toThrow(/unknown row filter 5/);
  });
});

describe("shareOf", () => {
  it("counts the pixels near a colour", () => {
    const red = [192, 57, 43];
    const rows = [
      [red, red, [255, 255, 255], [196, 60, 40]],
      [red, [0, 0, 0], red, [210, 57, 43]],
    ];
    const read = readPng(file("share.png", png(rows, [0])));
    expect(shareOf(read, BROWSER_PAGE_RGB)).toBe(5 / 8);
    expect(shareOf(read, BROWSER_PAGE_RGB, 20)).toBe(6 / 8);
  });
});

describe("serveTestPage", () => {
  it("serves the page on loopback, notes who asked, and nothing else", async () => {
    const page = await serveTestPage();
    try {
      expect(page.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/page\.html$/);
      const res = await fetch(page.url, { headers: { "user-agent": "probe/1" } });
      expect(await res.text()).toContain(`<title>${BROWSER_PAGE_TITLE}</title>`);
      expect((await fetch(page.url.replace("page.html", "other"))).status).toBe(404);
      expect(page.hits).toEqual(["probe/1"]);
    } finally {
      await page.close();
    }
  });
});

describe("browserCommands", () => {
  const URL = "http://127.0.0.1:1/page.html";

  /** Runs both commands, each its own bash, against a stand-in `agent-browser` logging each call; `fail` makes that subcommand exit 3. */
  function run(fail = "") {
    const bin = mkdtempSync(join(dir, "bin-"));
    const work = mkdtempSync(join(dir, "work-"));
    const log = join(work, "calls");
    writeFileSync(
      join(bin, "agent-browser"),
      `#!/bin/bash\necho "$*" >> ${JSON.stringify(log)}\n[[ $1 == "${fail}" ]] && exit 3\n[[ $1 == get ]] && echo "${BROWSER_PAGE_TITLE}"\n[[ $1 == open ]] && echo "opened $2"\nexit 0\n`,
    );
    chmodSync(join(bin, "agent-browser"), 0o755);
    const steps = browserCommands(URL, "shot.png").map((command) =>
      spawnSync("bash", ["-c", command], {
        cwd: work,
        env: { PATH: `${bin}:/usr/bin:/bin` },
        encoding: "utf8",
      }),
    );
    return {
      status: steps.map((s) => s.status),
      out: steps.map((s) => s.stdout),
      calls: readFileSync(log, "utf8").trim().split("\n"),
      bin,
      work,
    };
  }

  it("first names the agent-browser it found and opens; then reads the title, screenshots into the cwd, closes", () => {
    const r = run();
    expect(r.status).toEqual([0, 0]);
    expect(r.out).toEqual([
      `AGENT_BROWSER=${join(r.bin, "agent-browser")}\nopened ${URL}\n`,
      `TITLE=${BROWSER_PAGE_TITLE}\n`,
    ]);
    expect(r.calls).toEqual([
      `open ${URL}`,
      "get title",
      `screenshot ${join(r.work, "shot.png")}`,
      "close",
    ]);
  });

  it("the second still closes the browser when a step fails, and exits with that step's status", () => {
    const titled = run("get");
    expect(titled.status).toEqual([0, 3]);
    expect(titled.out[1]).toBe("");
    expect(titled.calls).toEqual([`open ${URL}`, "get title", "close"]);
    const shot = run("screenshot");
    expect(shot.status).toEqual([0, 3]);
    expect(shot.calls).toEqual([
      `open ${URL}`,
      "get title",
      `screenshot ${join(shot.work, "shot.png")}`,
      "close",
    ]);
    const opened = run("open");
    expect(opened.status).toEqual([3, 0]);
    expect(opened.calls).toEqual([
      `open ${URL}`,
      "get title",
      `screenshot ${join(opened.work, "shot.png")}`,
      "close",
    ]);
  });

  it("each is one line bash parses", () => {
    for (const command of browserCommands(URL, "s.png")) {
      expect(command).not.toContain("\n");
      expect(() => execFileSync("bash", ["-n", "-c", command])).not.toThrow();
    }
  });
});
