/**
 * Quotas for one deploy (PAGE-2). The defaults fit a small static site built with site-kit with
 * room to spare; the composition root may lower or raise them.
 */
export interface DeployLimits {
  /** One file. */
  maxFileBytes: number;
  /** All files of the deploy together. */
  maxTotalBytes: number;
  /** Files in the deploy (directories not counted). */
  maxFiles: number;
  /** Files plus directories seen while reading (archive entries or tree nodes). */
  maxEntries: number;
  /** Folder depth inside the deploy. */
  maxDepth: number;
  /** UTF-8 bytes of one path. */
  maxPathBytes: number;
  /** UTF-8 bytes of all paths together. */
  maxTotalPathBytes: number;
  /** Bytes read from an uploaded archive, before decompression. */
  maxArchiveBytes: number;
  /**
   * Bytes after gzip decompression. Tar headers and padding cost up to about 1 KB per entry on
   * top of the content, so this is the total cap plus that overhead; a gzip bomb stops here.
   */
  maxUnpackedBytes: number;
  /** Wall-clock time to read one archive or tree. */
  elapsedMs: number;
  /** Longest wait for the next chunk of an archive. */
  idleMs: number;
}

const MB = 1024 * 1024;

export const DEFAULT_LIMITS: DeployLimits = {
  maxFileBytes: 10 * MB,
  maxTotalBytes: 50 * MB,
  maxFiles: 2000,
  maxEntries: 4000,
  maxDepth: 12,
  maxPathBytes: 200,
  maxTotalPathBytes: 256 * 1024,
  maxArchiveBytes: 51 * MB,
  maxUnpackedBytes: 50 * MB + 4000 * 1024 + MB,
  elapsedMs: 120_000,
  idleMs: 15_000,
};

/** `DEFAULT_LIMITS` with some fields changed; keeps `maxUnpackedBytes` consistent unless given. */
export function deployLimits(over: Partial<DeployLimits> = {}): DeployLimits {
  const merged = { ...DEFAULT_LIMITS, ...over };
  if (over.maxUnpackedBytes === undefined) {
    merged.maxUnpackedBytes = merged.maxTotalBytes + merged.maxEntries * 1024 + MB;
  }
  return merged;
}
