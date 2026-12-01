/**
 * The deploy store (PAGE-3, PAGE-4), after ref-a `store.ts`. A local directory the API process
 * owns. Layout under `root`:
 *
 *   staging/<random>/…                               in-flight only; removed on failure and at boot
 *   spaces/<spaceHex>/<pageId>/deploys/<deployId>/…  immutable: dirs 0555, files 0444
 *   spaces/<spaceHex>/<pageId>/current               -> deploys/<deployId> (relative symlink)
 *
 * A deploy is written under `staging/`, validated, then renamed into place in one step, so a
 * half-written deploy never sits under `deploys/`. `current` is replaced by creating a new link
 * beside it and renaming it over (`symlinkSwap`), so a reader sees the old or the new version,
 * never none. The file server resolves `current` once per request (PAGE-4). The database is the
 * truth for which deploy is live; `reconcile` makes the links match it at boot.
 */
import { randomBytes } from "node:crypto";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { FileHandle } from "node:fs/promises";
import { sha256Hex } from "@polvo/base/node";

import { PagesError } from "./errors.js";
import {
  chmodTreeReadOnly,
  errno,
  mkdirSafe,
  openReadSafe,
  readdirSafe,
  readLinkSafe,
  removeTreeSafe,
  renameSafe,
  symlinkSwap,
  unlinkSafe,
  writeFileExclusive,
} from "./fsafe.js";
import { deployLimits } from "./limits.js";
import { readDirectory } from "./sources.js";
import { deployChecksum, type DeploySink } from "./validate.js";

export interface PageKey {
  spaceId: string;
  pageId: string;
}
export interface DeployKey extends PageKey {
  deploymentId: string;
}

export interface Staging {
  readonly id: string;
  readonly sink: DeploySink;
  /** Removes everything staged. Idempotent. */
  discard(): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuid(value: string, what: string): string {
  if (!UUID_RE.test(value)) throw new PagesError("invalid", `invalid ${what}`);
  return value;
}

export const pageRel = (k: PageKey) => `spaces/${uuid(k.spaceId, "space id").replaceAll("-", "")}/${uuid(k.pageId, "page id")}`;
export const deployRel = (k: DeployKey) => `${pageRel(k)}/deploys/${uuid(k.deploymentId, "deployment id")}`;
const currentRel = (k: PageKey) => `${pageRel(k)}/current`;

export interface DeployStore {
  readonly root: string;
  /** Creates the root folders. Call once before use. */
  init(): Promise<void>;
  stage(): Promise<Staging>;
  /** Moves a staged deploy into place and makes it read-only. */
  commit(staging: Staging, key: DeployKey): Promise<void>;
  hasDeploy(key: DeployKey): Promise<boolean>;
  /** Recomputes the checksum of a stored deploy from its bytes. */
  checksum(key: DeployKey): Promise<string>;
  /** Points `current` at a deploy, or removes it (null). Atomic. */
  setCurrent(page: PageKey, deploymentId: string | null): Promise<void>;
  /** The deploy `current` points at, or null. */
  current(page: PageKey): Promise<string | null>;
  /**
   * Opens a file of a deploy for reading, never following a link. Null when it does not exist
   * or is not a regular file. `rel` is a validated deploy-relative path.
   */
  openFile(key: DeployKey, rel: string): Promise<{ fh: FileHandle; size: number } | null>;
  /** True when `rel` is a directory in the deploy. */
  isDir(key: DeployKey, rel: string): Promise<boolean>;
  /** Removes one deploy. Refused while `current` points at it. */
  removeDeploy(key: DeployKey): Promise<void>;
  /** Removes a page's folder, its deploys and its link. */
  removePage(page: PageKey): Promise<void>;
  /** Deploy ids stored for a page. */
  listDeploys(page: PageKey): Promise<string[]>;
  /** Removes crash leftovers under `staging/`. */
  cleanStaging(): Promise<number>;
}

export function createDeployStore(root: string): DeployStore {
  let realRoot: string | null = null;
  const base = () => {
    if (!realRoot) throw new PagesError("unavailable", "The deploy store is not initialised.");
    return realRoot;
  };

  return {
    get root() {
      return realRoot ?? root;
    },

    async init() {
      await mkdir(root, { recursive: true, mode: 0o750 });
      realRoot = await realpath(root);
      await mkdirSafe(realRoot, "staging", 0o700);
      await mkdirSafe(realRoot, "spaces", 0o750);
    },

    async stage() {
      const id = randomBytes(12).toString("hex");
      const rel = `staging/${id}`;
      await mkdirSafe(base(), rel, 0o700);
      const made = new Set<string>();
      let discarded = false;
      return {
        id,
        async sink(path, data) {
          if (discarded) throw new PagesError("conflict", "staging was discarded");
          const parts = path.split("/");
          for (let i = 1; i < parts.length; i++) {
            const dir = parts.slice(0, i).join("/");
            if (made.has(dir)) continue;
            await mkdirSafe(base(), `${rel}/${dir}`, 0o755);
            made.add(dir);
          }
          return writeFileExclusive(base(), `${rel}/${path}`, data, 0o644);
        },
        async discard() {
          if (discarded) return;
          discarded = true;
          await removeTreeSafe(base(), rel);
        },
      };
    },

    async commit(staging, key) {
      const rel = deployRel(key);
      await mkdirSafe(base(), `${pageRel(key)}/deploys`, 0o755);
      try {
        await renameSafe(base(), `staging/${staging.id}`, rel);
      } catch (err) {
        if (errno(err) === "ENOTEMPTY" || errno(err) === "EEXIST") {
          throw new PagesError("conflict", "That deployment already exists in the store.");
        }
        throw err;
      }
      await chmodTreeReadOnly(base(), rel);
    },

    async hasDeploy(key) {
      return (await readdirSafe(base(), `${pageRel(key)}/deploys`)).includes(key.deploymentId);
    },

    async checksum(key) {
      const files: Record<string, { sha256: string; size: number }> = {};
      const limits = deployLimits({ maxEntries: 1_000_000, maxFiles: 1_000_000, maxTotalPathBytes: Number.MAX_SAFE_INTEGER });
      for await (const e of readDirectory(base(), deployRel(key), limits)) {
        if (e.type === "file") files[e.path] = { sha256: sha256Hex(e.data), size: e.data.length };
      }
      return deployChecksum(files);
    },

    async setCurrent(page, deploymentId) {
      await mkdirSafe(base(), pageRel(page), 0o755);
      if (deploymentId === null) {
        await unlinkSafe(base(), currentRel(page));
        return;
      }
      const key = { ...page, deploymentId };
      if (!(await this.hasDeploy(key))) throw new PagesError("not_found", "That deployment is not in the store.");
      await symlinkSwap(base(), currentRel(page), `deploys/${uuid(deploymentId, "deployment id")}`);
    },

    async current(page) {
      const target = await readLinkSafe(base(), currentRel(page));
      if (!target) return null;
      const m = /^deploys\/([0-9a-f-]{36})$/.exec(target);
      return m && UUID_RE.test(m[1]!) ? m[1]! : null;
    },

    async openFile(key, rel) {
      let fh: FileHandle;
      try {
        fh = await openReadSafe(base(), `${deployRel(key)}/${rel}`);
      } catch (err) {
        const code = errno(err);
        if (code === "ENOENT" || code === "ELOOP" || code === "ENOTDIR" || code === "EISDIR") return null;
        if (err instanceof Error && err.name === "FsafeError") return null;
        throw err;
      }
      const st = await fh.stat();
      if (!st.isFile()) {
        await fh.close();
        return null;
      }
      return { fh, size: st.size };
    },

    async isDir(key, rel) {
      try {
        const st = await lstat(join(base(), deployRel(key), ...rel.split("/")));
        return st.isDirectory();
      } catch {
        // ignore: absent or unreadable is not a directory we serve
        return false;
      }
    },

    async removeDeploy(key) {
      if ((await this.current(key)) === key.deploymentId) {
        throw new PagesError("conflict", "That deployment is live. Unpublish or publish another version first.");
      }
      await removeTreeSafe(base(), deployRel(key));
    },

    async removePage(page) {
      await unlinkSafe(base(), currentRel(page)).catch(() => undefined); // ignore: no live link to remove; the tree goes next
      await removeTreeSafe(base(), pageRel(page));
    },

    async listDeploys(page) {
      return (await readdirSafe(base(), `${pageRel(page)}/deploys`)).filter((n) => UUID_RE.test(n));
    },

    async cleanStaging() {
      const names = await readdirSafe(base(), "staging");
      for (const n of names) await removeTreeSafe(base(), `staging/${n}`);
      return names.length;
    },
  };
}
