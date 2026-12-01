/**
 * Bounded streaming tar reader, ported from ref-a `apps/api/src/services/sites/tar.ts`. Nothing
 * runs `tar -x`: an uploaded archive is parsed here entry by entry, every header is checked
 * before its body is read, and nothing touches the filesystem until validation passes. This
 * keeps macOS (bsdtar) and Linux (GNU tar) behaviour identical, needs no tar binary, and adds no
 * dependency.
 *
 * Accepted: POSIX ustar (with the 155-byte prefix), GNU (`L` long names), PAX `x` headers with
 * only `path`, `size` and `mtime`, optionally gzip-compressed (detected by magic).
 * Refused: symlinks, hard links, devices, FIFOs, PAX global headers, GNU long link names,
 * sparse or multi-volume entries, v7 headers without magic, base-256 sizes.
 *
 * Caps: compressed bytes, unpacked bytes (the gzip-bomb stop), entries, bytes per path and in
 * total, per-file size (from the header, before the body), elapsed and idle time.
 */
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";

import { FatalIssue, shown, type DeployIssueReason } from "./errors.js";
import type { DeployLimits } from "./limits.js";

const BLOCK = 512;
const PAX_MAX_BYTES = 8 * 1024;
const LONGNAME_MAX_BYTES = 4 * 1024;
const MAX_META_PER_ENTRY = 2;
const PAX_KEYS = new Set(["path", "size", "mtime"]);

export type TreeEntry = { type: "file"; path: string; data: Buffer } | { type: "dir"; path: string };

/** A byte source: a Node `Readable`, a web stream, or any async iterable of chunks. */
export type ByteSource = AsyncIterable<Uint8Array>;

const fatal = (reason: DeployIssueReason, message: string, file?: string): FatalIssue =>
  new FatalIssue(file === undefined ? { reason, message } : { reason, message, file });

const utf8 = new TextDecoder("utf-8", { fatal: true });

function cstr(buf: Buffer): Buffer {
  const nul = buf.indexOf(0);
  return nul === -1 ? buf : buf.subarray(0, nul);
}

function parseOctal(field: Buffer, what: string): number {
  if (field.length > 0 && (field[0]! & 0x80) !== 0) {
    throw fatal("file_too_large", `The archive uses a base-256 ${what}, which is not supported.`);
  }
  const text = field
    .toString("latin1")
    .replace(/[\0 ]+$/, "")
    .replace(/^ +/, "");
  if (text === "") return 0;
  if (!/^[0-7]{1,12}$/.test(text)) throw fatal("tar_malformed", `The archive has an invalid ${what} field.`);
  return parseInt(text, 8);
}

function isZero(b: Buffer): boolean {
  for (let i = 0; i < b.length; i++) if (b[i] !== 0) return false;
  return true;
}

function checksumOk(header: Buffer): boolean {
  const stored = parseOctal(header.subarray(148, 156), "checksum");
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < BLOCK; i++) {
    const b = i >= 148 && i < 156 ? 0x20 : header[i]!;
    unsigned += b;
    signed += b > 127 ? b - 256 : b;
  }
  return stored === unsigned || stored === signed;
}

function magicOf(header: Buffer): "posix" | "gnu" | null {
  const magic = header.subarray(257, 263).toString("latin1");
  const version = header.subarray(263, 265).toString("latin1");
  if (magic === "ustar\0" && version === "00") return "posix";
  if (magic === "ustar " && version === " \0") return "gnu";
  return null;
}

function parsePax(data: Buffer): { path?: Buffer; size?: number } {
  const out: { path?: Buffer; size?: number } = {};
  const bad = () => fatal("tar_malformed", "A PAX header is malformed.");
  let pos = 0;
  while (pos < data.length) {
    if (data[pos] === 0 && isZero(data.subarray(pos))) break;
    const space = data.indexOf(0x20, pos);
    if (space === -1 || space - pos > 8) throw bad();
    const lenText = data.subarray(pos, space).toString("latin1");
    if (!/^[1-9][0-9]*$/.test(lenText)) throw bad();
    const end = pos + parseInt(lenText, 10);
    if (end > data.length || data[end - 1] !== 0x0a) throw bad();
    const record = data.subarray(space + 1, end - 1);
    const eq = record.indexOf(0x3d);
    if (eq <= 0) throw bad();
    const key = record.subarray(0, eq).toString("latin1");
    const value = record.subarray(eq + 1);
    if (!PAX_KEYS.has(key)) {
      throw fatal("pax_unsupported", "The archive uses PAX header fields that are not supported.");
    }
    if (key === "path") out.path = Buffer.from(value);
    else if (key === "size") {
      const text = value.toString("latin1");
      if (!/^[0-9]{1,15}$/.test(text)) throw bad();
      out.size = parseInt(text, 10);
    } else if (!/^-?[0-9]{1,20}(\.[0-9]{1,9})?$/.test(value.toString("latin1"))) throw bad();
    pos = end;
  }
  return out;
}

/** Pulls chunks with idle, elapsed and abort guards and a byte cap; hands out exact runs. */
class ChunkReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private total = 0;
  private eof = false;
  private readonly deadline: number;

  constructor(
    private readonly it: AsyncIterator<Uint8Array>,
    private readonly cap: { bytes: number; reason: DeployIssueReason; message: string },
    private readonly limits: Pick<DeployLimits, "elapsedMs" | "idleMs">,
    private readonly signal: AbortSignal | undefined,
  ) {
    this.deadline = Date.now() + limits.elapsedMs;
  }

  private async pull(): Promise<boolean> {
    if (this.eof) return false;
    if (this.signal?.aborted) throw fatal("aborted", "Reading the site was cancelled.");
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) throw fatal("timeout", "Reading the site took too long.");
    const wait = Math.min(remaining, this.limits.idleMs);
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const guard = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(fatal("timeout", "Reading the site took too long.")), wait);
        onAbort = () => reject(fatal("aborted", "Reading the site was cancelled."));
        this.signal?.addEventListener("abort", onAbort, { once: true });
      });
      const next = await Promise.race([this.it.next(), guard]);
      if (next.done) {
        this.eof = true;
        return false;
      }
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      this.total += chunk.length;
      if (this.total > this.cap.bytes) throw fatal(this.cap.reason, this.cap.message);
      if (chunk.length > 0) {
        this.chunks.push(chunk);
        this.buffered += chunk.length;
      }
      return true;
    } finally {
      clearTimeout(timer);
      if (onAbort) this.signal?.removeEventListener("abort", onAbort);
    }
  }

  async read(n: number): Promise<Buffer | null> {
    while (this.buffered < n) {
      if (!(await this.pull())) {
        if (this.buffered === 0) return null;
        throw fatal("tar_truncated", "The archive is truncated.");
      }
    }
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    while (filled < n) {
      const head = this.chunks[0]!;
      const take = Math.min(head.length, n - filled);
      head.copy(out, filled, 0, take);
      filled += take;
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
    }
    this.buffered -= n;
    return out;
  }

  async exactly(n: number): Promise<Buffer> {
    if (n === 0) return Buffer.alloc(0);
    const buf = await this.read(n);
    if (buf === null) throw fatal("tar_truncated", "The archive is truncated.");
    return buf;
  }

  async drainZeros(): Promise<void> {
    for (;;) {
      for (const c of this.chunks) {
        if (!isZero(c)) throw fatal("tar_malformed", "Unexpected data after the end of the archive.");
      }
      this.chunks = [];
      this.buffered = 0;
      if (!(await this.pull())) return;
    }
  }
}

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

/** Counts and caps compressed bytes as they pass. */
async function* capped(source: ByteSource, max: number): AsyncGenerator<Buffer> {
  let total = 0;
  for await (const chunk of source) {
    total += chunk.length;
    if (total > max) throw fatal("archive_too_large", "The uploaded archive is larger than allowed.");
    yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  }
}

/**
 * Decompresses when the stream starts with the gzip magic. The output is read through the
 * tar reader, whose byte cap is the unpacked cap, so a bomb stops after `maxUnpackedBytes`.
 */
async function* maybeGunzip(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const it = source[Symbol.asyncIterator]();
  const first = await it.next();
  if (first.done) return;
  const head = first.value;
  const rest: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator]: () => ({
      next: () => it.next(),
      return: async (v?: unknown) => {
        await it.return?.(v);
        return { done: true as const, value: undefined };
      },
    }),
  };
  if (!(head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b)) {
    yield head;
    yield* rest;
    return;
  }
  const input = Readable.from(
    (async function* () {
      yield head;
      yield* rest;
    })(),
  );
  const gunzip = createGunzip();
  input.on("error", (err) => gunzip.destroy(err));
  input.pipe(gunzip);
  try {
    for await (const chunk of gunzip) yield chunk as Buffer;
  } catch (err) {
    if (err instanceof FatalIssue) throw err;
    throw fatal("tar_malformed", "The archive is not valid gzip.");
  } finally {
    input.destroy();
    gunzip.destroy();
  }
}

/**
 * Yields file and directory entries in archive order. Paths are decoded (strict UTF-8) but not
 * normalized; `validate.ts` owns path rules. Throws `FatalIssue` on the first violation.
 */
export async function* readTar(
  source: ByteSource,
  limits: DeployLimits,
  signal?: AbortSignal,
): AsyncGenerator<TreeEntry, void, undefined> {
  const unpacked = maybeGunzip(capped(source, limits.maxArchiveBytes));
  const it = unpacked[Symbol.asyncIterator]();
  const reader = new ChunkReader(
    it,
    {
      bytes: limits.maxUnpackedBytes,
      reason: "archive_too_large",
      message: "The archive unpacks to more than allowed.",
    },
    limits,
    signal,
  );
  let completed = false;
  let entries = 0;
  let totalPathBytes = 0;
  try {
    let paxPath: Buffer | undefined;
    let paxSize: number | undefined;
    let longName: Buffer | undefined;
    let metaCount = 0;
    for (;;) {
      const header = await reader.read(BLOCK);
      if (header === null) throw fatal("tar_truncated", "The archive has no end marker.");
      if (isZero(header)) {
        if (metaCount > 0) throw fatal("tar_malformed", "An extended header has no entry.");
        await reader.drainZeros();
        completed = true;
        return;
      }
      if (!checksumOk(header)) throw fatal("tar_malformed", "A tar header checksum is wrong.");
      const magic = magicOf(header);
      if (magic === null) {
        throw fatal("tar_format", "The archive format is not supported (ustar, GNU or PAX only).");
      }
      const type = String.fromCharCode(header[156]!);
      const headerSize = parseOctal(header.subarray(124, 136), "size");

      if (type === "x" || type === "L") {
        if (++metaCount > MAX_META_PER_ENTRY) throw fatal("tar_malformed", "Too many extended headers in a row.");
        const cap = type === "x" ? PAX_MAX_BYTES : LONGNAME_MAX_BYTES;
        if (headerSize > cap) throw fatal("tar_malformed", "An extended header is too large.");
        const data = await reader.exactly(headerSize);
        await reader.exactly(padding(headerSize));
        if (type === "x") {
          const pax = parsePax(data);
          if (pax.path) paxPath = pax.path;
          if (pax.size !== undefined) paxSize = pax.size;
        } else {
          longName = Buffer.from(cstr(data));
        }
        continue;
      }

      let rawPath: Buffer;
      if (paxPath) rawPath = paxPath;
      else if (longName) rawPath = longName;
      else {
        const name = cstr(header.subarray(0, 100));
        const prefix = magic === "posix" ? cstr(header.subarray(345, 500)) : Buffer.alloc(0);
        rawPath = prefix.length > 0 ? Buffer.concat([prefix, Buffer.from("/"), name]) : Buffer.from(name);
      }
      const size = paxSize ?? headerSize;
      paxPath = undefined;
      paxSize = undefined;
      longName = undefined;
      metaCount = 0;

      const where = shown(rawPath.subarray(0, 120).toString("utf8"));
      switch (type) {
        case "0":
        case "\0":
        case "5":
          break;
        case "1":
          throw fatal("hardlink", `Hard links are not allowed: "${where}".`, where);
        case "2":
          throw fatal("symlink", `Symbolic links are not allowed: "${where}".`, where);
        case "3":
        case "4":
        case "6":
          throw fatal("special_file", `Device files and FIFOs are not allowed: "${where}".`, where);
        default:
          throw fatal("unsupported_entry", `The archive has an unsupported entry type at "${where}".`, where);
      }

      if (rawPath.length === 0) throw fatal("tar_malformed", "An entry has an empty name.");
      if (rawPath.length > limits.maxPathBytes) {
        throw fatal("path_too_long", `A path is longer than ${limits.maxPathBytes} bytes: "${where}".`, where);
      }
      totalPathBytes += rawPath.length;
      if (totalPathBytes > limits.maxTotalPathBytes) {
        throw fatal("paths_too_large", "The archive's paths are too long in total.");
      }
      if (++entries > limits.maxEntries) {
        throw fatal("too_many_entries", `The archive has more than ${limits.maxEntries} entries.`);
      }
      let path: string;
      try {
        path = utf8.decode(rawPath);
      } catch {
        throw fatal("non_utf8_name", `An entry name is not valid UTF-8 ("${where}").`, where);
      }

      if (type === "5") {
        if (size !== 0) throw fatal("tar_malformed", "A directory entry has data.", where);
        yield { type: "dir", path };
        continue;
      }
      if (size > limits.maxFileBytes) {
        throw fatal("file_too_large", `"${where}" is larger than ${limits.maxFileBytes} bytes.`, where);
      }
      const data = await reader.exactly(size);
      await reader.exactly(padding(size));
      yield { type: "file", path, data };
    }
  } finally {
    // ignore: closes a source we stopped reading; its own failure changes nothing here
    if (!completed) void Promise.resolve(it.return?.(undefined)).catch(() => undefined);
  }
}

// --- writer (tests and tooling) --------------------------------------------------------------

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, "0") + "\0";
}

/**
 * One raw ustar header. Exported for tests that need hostile archives (links, devices,
 * traversal); `writeTar` builds ordinary ones.
 */
export function tarHeader(o: {
  path: string;
  size?: number;
  type?: string;
  linkName?: string;
  mode?: number;
}): Buffer {
  const h = Buffer.alloc(BLOCK);
  const name = Buffer.from(o.path, "utf8");
  if (name.length > 100) throw new Error("tarHeader: path longer than 100 bytes");
  name.copy(h, 0);
  h.write(octal(o.mode ?? (o.type === "5" ? 0o755 : 0o644), 8), 100, "latin1");
  h.write(octal(0, 8), 108, "latin1");
  h.write(octal(0, 8), 116, "latin1");
  h.write(octal(o.size ?? 0, 12), 124, "latin1");
  h.write(octal(0, 12), 136, "latin1");
  h.write("        ", 148, "latin1");
  h.write(o.type ?? "0", 156, "latin1");
  if (o.linkName) h.write(o.linkName, 157, "utf8");
  h.write("ustar\0", 257, "latin1");
  h.write("00", 263, "latin1");
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i]!;
  h.write(octal(sum, 7) + " ", 148, "latin1");
  return h;
}

/** A plain ustar archive of files and directories (no compression). */
export function writeTar(entries: readonly ({ path: string; data: Uint8Array } | { path: string; dir: true })[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    if ("dir" in e) {
      parts.push(tarHeader({ path: e.path, type: "5" }));
      continue;
    }
    parts.push(tarHeader({ path: e.path, size: e.data.length }));
    parts.push(Buffer.from(e.data));
    parts.push(Buffer.alloc(padding(e.data.length)));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}
