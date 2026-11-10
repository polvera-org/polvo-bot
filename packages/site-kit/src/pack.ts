/**
 * `polvo-site package`: the built output as one deterministic `.tar.gz` (ustar, sorted paths,
 * zero mtimes, regular files and folders only). Written in-process: no `tar` binary, so the
 * archive is the same on macOS and Linux. It is what the pages API accepts as an upload
 * (`POST /api/pages/:name/deployments`); an agent in its own checkout uses `page_deploy`
 * instead, which reads the folder directly.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";

import { DEFAULT_OUT_DIR, SiteError } from "./common.js";

const BLOCK = 512;
const pad = (n: number) => (BLOCK - (n % BLOCK)) % BLOCK;
const octal = (v: number, len: number) => v.toString(8).padStart(len - 1, "0") + "\0";

function header(path: string, size: number, type: "0" | "5" | "x"): Buffer {
  const h = Buffer.alloc(BLOCK);
  const bytes = Buffer.from(path, "utf8");
  let name = bytes;
  let prefix = Buffer.alloc(0);
  if (bytes.length > 100) {
    // ustar: split at a "/" so the name fits 100 bytes and the prefix 155.
    const cut = path.lastIndexOf("/", path.length - 1);
    const p = Buffer.from(path.slice(0, cut), "utf8");
    const n = Buffer.from(path.slice(cut + 1), "utf8");
    if (cut <= 0 || p.length > 155 || n.length > 100) throw new Error("path too long for ustar");
    name = n;
    prefix = p;
  }
  name.copy(h, 0);
  h.write(octal(type === "5" ? 0o755 : 0o644, 8), 100, "latin1");
  h.write(octal(0, 8), 108, "latin1");
  h.write(octal(0, 8), 116, "latin1");
  h.write(octal(size, 12), 124, "latin1");
  h.write(octal(0, 12), 136, "latin1");
  h.write("        ", 148, "latin1");
  h.write(type, 156, "latin1");
  h.write("ustar\0", 257, "latin1");
  h.write("00", 263, "latin1");
  prefix.copy(h, 345);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i]!;
  h.write(octal(sum, 7) + " ", 148, "latin1");
  return h;
}

function entry(path: string, data: Buffer | null): Buffer[] {
  const type = data === null ? "5" : "0";
  const size = data?.length ?? 0;
  try {
    return [header(path, size, type), ...(data ? [data, Buffer.alloc(pad(size))] : [])];
  } catch {
    // Too long for ustar's split: a PAX header carries the path.
    const rec = (k: string, v: string) => {
      const body = ` ${k}=${v}\n`;
      let len = Buffer.byteLength(body) + 1;
      while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
      return `${len}${body}`;
    };
    const pax = Buffer.from(rec("path", path), "utf8");
    return [header("PaxHeader", pax.length, "x"), pax, Buffer.alloc(pad(pax.length)), header("long-path", size, type), ...(data ? [data, Buffer.alloc(pad(size))] : [])];
  }
}

async function walk(root: string, rel = ""): Promise<{ path: string; dir: boolean }[]> {
  const out: { path: string; dir: boolean }[] = [];
  for (const name of (await readdir(join(root, rel))).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    const st = await lstat(join(root, r));
    if (st.isSymbolicLink()) throw new SiteError("output_invalid", `${r} is a symbolic link; the build output must hold plain files only.`);
    if (st.isDirectory()) {
      out.push({ path: r, dir: true }, ...(await walk(root, r)));
    } else if (st.isFile()) out.push({ path: r, dir: false });
    else throw new SiteError("output_invalid", `${r} is not a regular file.`);
  }
  return out;
}

export interface PackResult {
  file: string;
  bytes: number;
  sha256: string;
  files: number;
}

export async function packSite(o: { cwd?: string; out?: string; file?: string } = {}): Promise<PackResult> {
  const cwd = resolve(o.cwd ?? process.cwd());
  const outDir = resolve(cwd, o.out ?? DEFAULT_OUT_DIR);
  if (!existsSync(join(outDir, "index.html"))) {
    throw new SiteError("output_invalid", `There is no built site at ${o.out ?? DEFAULT_OUT_DIR}. Run \`polvo-site build\` first.`);
  }
  const target = resolve(cwd, o.file ?? `${o.out ?? DEFAULT_OUT_DIR}.tar.gz`);
  if (target.startsWith(outDir + sep)) throw new SiteError("usage", "The archive can't be written inside the folder it packs.");
  const parts: Buffer[] = [];
  let files = 0;
  for (const e of await walk(outDir)) {
    if (e.dir) parts.push(...entry(`${e.path}/`, null));
    else {
      parts.push(...entry(e.path, await readFile(join(outDir, e.path))));
      files++;
    }
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  const gz = gzipSync(Buffer.concat(parts), { level: 9 });
  await writeFile(target, gz);
  return { file: target, bytes: gz.length, sha256: createHash("sha256").update(gz).digest("hex"), files };
}
