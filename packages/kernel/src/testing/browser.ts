// What a harness's live test needs to prove that a computer run drives the browser (#371): a
// loopback page of one known colour, the `bash` command an agent would run against it with the
// `agent-browser` shim, and a reader for the PNG it leaves, so the test checks the page is in the
// picture rather than that some file exists. No network beyond loopback, no test-runner dependency.
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { AGENT_BIN_DIR } from "../harness/env.js";

/** The shim a computer run finds first on PATH (deploy/agent/bin/agent-browser). */
export const AGENT_BROWSER_SHIM = join(AGENT_BIN_DIR, "agent-browser");

/** Why a browser live test cannot run here, or null when the shim is installed. */
export function browserMissing(): string | null {
  return existsSync(AGENT_BROWSER_SHIM) ? null : `${AGENT_BROWSER_SHIM} is not installed`;
}

/** The test page: its title and the colour that fills it. */
export const BROWSER_PAGE_TITLE = "Polvo browser check";
export const BROWSER_PAGE_RGB: readonly [number, number, number] = [192, 57, 43];

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>${BROWSER_PAGE_TITLE}</title></head>
<body style="margin:0;min-height:100vh;background:rgb(${BROWSER_PAGE_RGB.join(",")})">
<h1 style="margin:0;color:#fff;font:bold 48px sans-serif">Polvo browser check</h1>
</body></html>
`;

export interface TestPage {
  /** The page's address on 127.0.0.1. */
  url: string;
  /** The `user-agent` of every request for the page, in order. */
  hits: string[];
  close(): Promise<void>;
}

/** Serves the test page on 127.0.0.1 at `/page.html`; anything else is a 404. */
export async function serveTestPage(): Promise<TestPage> {
  const hits: string[] = [];
  const server: Server = createServer((req, res) => {
    if (req.url !== "/page.html") {
      res.writeHead(404).end();
      return;
    }
    hits.push(req.headers["user-agent"] ?? "");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/page.html`,
    hits,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

/**
 * The two commands an agent runs, as two `bash` calls, the way agents use the browser: the
 * browser's daemon must outlive the first call without holding it open.
 *
 * 1. Print which `agent-browser` the shell finds (`AGENT_BROWSER=<path>`) and open `url`.
 * 2. Print the page's title (`TITLE=<title>`), screenshot it to `<cwd>/<shot>`, and always close
 *    the browser, so nothing outlives the run. Exits with the first failure's status.
 *
 * Neither names a folder of the run's: `shot` is relative to the command's working directory.
 */
export function browserCommands(url: string, shot: string): [string, string] {
  return [
    `printf 'AGENT_BROWSER=%s\\n' "$(command -v agent-browser)" && agent-browser open '${url}'`,
    [
      `title=$(agent-browser get title)`,
      `printf 'TITLE=%s\\n' "$title"`,
      `agent-browser screenshot "$PWD/${shot}"`,
    ]
      .join(" && ")
      .concat("; rc=$?; agent-browser close >/dev/null 2>&1; exit $rc"),
  ];
}

export interface Png {
  width: number;
  height: number;
  /** Red, green and blue of the pixel at (x, y). */
  rgb(x: number, y: number): [number, number, number];
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Bytes per pixel by colour type, at 8 bits a sample: RGB, RGBA. */
const CHANNELS: Record<number, number> = { 2: 3, 6: 4 };

/** Reads an 8-bit RGB or RGBA PNG, not interlaced (what Chrome writes). Throws on anything else. */
export function readPng(file: string): Png {
  const buf = readFileSync(file);
  if (!buf.subarray(0, 8).equals(SIGNATURE)) throw new Error(`${file}: not a PNG`);
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  for (let at = 8; at + 8 <= buf.length;) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = CHANNELS[data[9]!] ?? 0;
      if (data[8] !== 8 || channels === 0 || data[12] !== 0)
        throw new Error(`${file}: only 8-bit RGB or RGBA, not interlaced`);
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (width === 0 || idat.length === 0) throw new Error(`${file}: no image data`);
  const pixels = unfilter(inflateSync(Buffer.concat(idat)), width, height, channels);
  return {
    width,
    height,
    rgb: (x, y) => {
      const i = (y * width + x) * channels;
      return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    },
  };
}

/** Undoes the PNG row filters (none, sub, up, average, Paeth). */
function unfilter(raw: Buffer, width: number, height: number, bpp: number): Uint8Array {
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) throw new Error("PNG: image data is short");
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i]!;
      const a = i >= bpp ? out[row + i - bpp]! : 0;
      const b = y > 0 ? out[row - stride + i]! : 0;
      const c = i >= bpp && y > 0 ? out[row - stride + i - bpp]! : 0;
      out[row + i] = (x + predict(filter, a, b, c)) & 0xff;
    }
  }
  return out;
}

function predict(filter: number, a: number, b: number, c: number): number {
  switch (filter) {
    case 0:
      return 0;
    case 1:
      return a;
    case 2:
      return b;
    case 3:
      return (a + b) >> 1;
    case 4: {
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    default:
      throw new Error(`PNG: unknown row filter ${filter}`);
  }
}

/** The share (0..1) of the picture's pixels within `tolerance` of `rgb` on every channel. */
export function shareOf(png: Png, rgb: readonly [number, number, number], tolerance = 8): number {
  let hits = 0;
  for (let y = 0; y < png.height; y++)
    for (let x = 0; x < png.width; x++) {
      const p = png.rgb(x, y);
      if (p.every((v, i) => Math.abs(v - rgb[i]!) <= tolerance)) hits++;
    }
  return hits / (png.width * png.height);
}
