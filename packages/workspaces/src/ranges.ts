// What a branch or a range changes, for the publish and land gates and a proposal's diff view.
// Reads the host-owned mirror only. Split from workspaces.ts.

import { SHA_RE, parseStat, statOf, type WsCore } from "./core.js";
import { WorkspaceError } from "./errors.js";
import type { MergeStat } from "./merge.js";
import { AGENT_BRANCH_RE, literal, PACKAGE_DEPENDENCY_KEYS } from "./paths.js";
import { outsideOwn } from "./pinned-own.js";
import type { SnapshotOps } from "./snapshot.js";
import type { CheckoutRef, DiffStat, FilePatch } from "./types.js";

export function createRangeOps(core: WsCore, snap: SnapshotOps) {
  const {
    maxPatchBytes,
    maxDiffBytes,
    maxPatchFiles,
    isHidden,
    hostGit,
    mirrorOf,
    checkRef,
  } = core;
  const { tipOf, scriptsChanged, packageFieldsChanged, forkPoint } = snap;
  return {
    /**
     * What the branch changes against its base, for a publish gate (contract G8): the files, the
     * `package.json` files whose `scripts` differ (a script runs on install or test), and those
     * whose dependency fields differ (`PACKAGE_DEPENDENCY_KEYS`; a fix that lands may not).
     */
    async branchChanges(c: CheckoutRef): Promise<{
      tip: string;
      files: string[];
      packageScriptsChanged: string[];
      packageDepsChanged: string[];
    }> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const tip = await tipOf(mirror, c);
      const files = (
        await hostGit(mirror, [
          "diff",
          "--name-only",
          "-z",
          "--no-renames",
          "--no-ext-diff",
          c.baseSha,
          tip,
        ])
      ).stdout
        .split("\0")
        .filter(Boolean);
      const packageScriptsChanged = await scriptsChanged(mirror, c.baseSha, tip, files);
      const packageDepsChanged = await packageFieldsChanged(mirror, c.baseSha, tip, files, PACKAGE_DEPENDENCY_KEYS);
      return { tip, files, packageScriptsChanged, packageDepsChanged };
    },

    /**
     * The files the branch changes against its pinned commit that the pull request's own diff does
     * not touch (`pinned-own.ts`); what `commit` returns as `outside`, for a commit made earlier.
     */
    async branchOutside(c: CheckoutRef): Promise<string[]> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const tip = await tipOf(mirror, c);
      return outsideOwn(hostGit, mirror, {
        checkoutPath: c.checkoutPath,
        baseSha: c.baseSha,
        tree: `${tip}^{tree}`,
      });
    },

    /**
     * What the branch changes against the commit it started from, as one patch with no context
     * lines and moves shown as renames: the host's guard on a fix commit (#256) reads it. Cut at
     * `maxDiffBytes`; `truncated` then says the patch is incomplete.
     */
    async branchPatch(c: CheckoutRef): Promise<{ patch: string; truncated: boolean }> {
      checkRef(c);
      const mirror = await mirrorOf(c.mirrorPath);
      const tip = await tipOf(mirror, c);
      // -1: killed once the output passed the cap (anything else at -1 is a real failure).
      const r = await hostGit(
        mirror,
        ["diff", "-U0", "-M", "--no-ext-diff", "--no-textconv", "--no-color", c.baseSha, tip],
        { maxOutputBytes: maxDiffBytes + 1, ok: [0, -1] },
      );
      if (r.code !== 0 && !r.overflow)
        throw new WorkspaceError("git", `git diff failed: ${r.stderr.trim().slice(0, 400)}`);
      if (!r.overflow && r.raw.byteLength <= maxDiffBytes)
        return { patch: r.stdout, truncated: false };
      // Cut at the last whole line under the cap.
      const head = r.raw.subarray(0, maxDiffBytes);
      const end = head.lastIndexOf(0x0a);
      return { patch: head.subarray(0, end + 1).toString("utf8"), truncated: true };
    },

    /**
     * What a merge commit on the branch is made of, for the land gate of a base sync (github-loop
     * design §4.4): the tip's parents, the paths where the tip differs from `base` (anything not
     * listed is exactly as the base has it), and whether `base` is in `remoteBase` (the base
     * branch's head on the remote now; false when the mirror lacks that commit).
     */
    async mergeFacts(
      c: CheckoutRef,
      o: { base: string; remoteBase: string | null },
    ): Promise<{ tip: string; parents: string[]; differFromBase: string[]; baseContained: boolean }> {
      checkRef(c);
      if (!SHA_RE.test(o.base) || (o.remoteBase !== null && !SHA_RE.test(o.remoteBase)))
        throw new WorkspaceError("config", "invalid sha");
      const mirror = await mirrorOf(c.mirrorPath);
      const tip = await tipOf(mirror, c);
      const line = (await hostGit(mirror, ["rev-list", "--parents", "-n", "1", tip])).stdout.trim();
      const differFromBase = (
        await hostGit(mirror, ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", o.base, tip])
      ).stdout
        .split("\0")
        .filter(Boolean);
      let baseContained = o.remoteBase === o.base;
      if (!baseContained && o.remoteBase) {
        const r = await hostGit(mirror, ["merge-base", "--is-ancestor", o.base, o.remoteBase], { ok: [0, 1, 128] });
        baseContained = r.code === 0;
      }
      return { tip, parents: line.split(" ").slice(1), differFromBase, baseContained };
    },

    /**
     * What `tip` (a sha or an `agent/*` branch) changes against `base` (a branch of the mirror or a
     * sha), measured from their merge base (`baseSha`): the numbers a pull request proposal shows
     * and the paths its warnings and the CI guard read. No rename detection.
     */
    async rangeStat(o: {
      mirrorPath: string;
      base: string;
      tip: string;
    }): Promise<{ baseSha: string; tipSha: string; stat: MergeStat }> {
      const mirror = await mirrorOf(o.mirrorPath);
      let tipSha: string;
      if (SHA_RE.test(o.tip)) tipSha = o.tip;
      else {
        if (!AGENT_BRANCH_RE.test(o.tip))
          throw new WorkspaceError("refused", "not an agent branch");
        const r = await hostGit(
          mirror,
          ["rev-parse", "--verify", "-q", `refs/heads/${o.tip}^{commit}`],
          {
            ok: [0, 1],
          },
        );
        if (r.code !== 0) throw new WorkspaceError("notfound", "the branch does not exist");
        tipSha = r.stdout.trim();
      }
      const baseSha = await forkPoint(mirror, o.base, tipSha);
      const num = (
        await hostGit(mirror, [
          "diff",
          "--numstat",
          "-z",
          "--no-renames",
          "--no-ext-diff",
          "--no-textconv",
          baseSha,
          tipSha,
        ])
      ).stdout;
      let additions = 0;
      let deletions = 0;
      const seen = new Set<string>();
      for (const entry of num.split("\0").filter(Boolean)) {
        const [ins, del, ...rest] = entry.split("\t");
        const file = rest.join("\t");
        if (!file) continue;
        seen.add(file);
        // A binary file shows `-`: a changed file with 0 lines.
        if (ins !== "-") additions += Number(ins) || 0;
        if (del !== "-") deletions += Number(del) || 0;
      }
      const paths = [...seen].sort();
      const symlinks: string[] = [];
      if (paths.length > 0) {
        // -z: ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0" per file.
        const parts = (
          await hostGit(mirror, [
            "diff",
            "--raw",
            "-z",
            "--no-renames",
            "--no-abbrev",
            "--no-ext-diff",
            baseSha,
            tipSha,
          ])
        ).stdout.split("\0");
        for (let i = 0; i + 1 < parts.length; i += 2) {
          const meta = parts[i]!;
          const file = parts[i + 1]!;
          if (meta.startsWith(":") && file && meta.slice(1).split(" ")[1] === "120000")
            symlinks.push(file);
        }
        symlinks.sort();
      }
      const scripts = await scriptsChanged(mirror, baseSha, tipSha, paths);
      return {
        baseSha,
        tipSha,
        stat: {
          files: paths.length,
          additions,
          deletions,
          paths,
          packageScriptsChanged: scripts.length > 0,
          symlinks,
        },
      };
    },

    /**
     * What `tip` changes against `base`, both commits of the mirror (full shas): the numbers per
     * file and one patch per file, capped as `diff` is. A pull request proposal's "View changes"
     * reads its pinned `base..tip` with it. Sensitive files are listed, never shown; binary files
     * have no patch. Reads the host-owned mirror only.
     */
    async rangeDiff(o: { mirrorPath: string; base: string; tip: string }): Promise<{
      stat: DiffStat;
      patches: FilePatch[];
      truncated: boolean;
    }> {
      if (!SHA_RE.test(o.base) || !SHA_RE.test(o.tip))
        throw new WorkspaceError("refused", "a range diff is between two commits");
      const mirror = await mirrorOf(o.mirrorPath);
      const range = ["--no-renames", "--no-ext-diff", "--no-textconv", "-z", o.base, o.tip];
      const num = (await hostGit(mirror, ["diff", "--numstat", ...range])).stdout;
      const names = (await hostGit(mirror, ["diff", "--name-status", ...range])).stdout;
      const files = parseStat(num, names, isHidden);
      const visible = files.filter((f) => !f.hidden && !f.binary);
      const wanted = visible.slice(0, maxPatchFiles);
      const flags = [
        "diff",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        o.base,
        o.tip,
        "--",
      ];
      const patchOf = new Map<string, string>();
      if (wanted.length) {
        const out = (await hostGit(mirror, [...flags, ...wanted.map((f) => literal(f.path))]))
          .stdout;
        const parts = out.split(/^(?=diff --git )/m).filter((x) => x.startsWith("diff --git "));
        if (parts.length === wanted.length)
          wanted.forEach((f, i) => patchOf.set(f.path, parts[i]!));
        else
          for (const f of wanted)
            patchOf.set(f.path, (await hostGit(mirror, [...flags, literal(f.path)])).stdout);
      }
      let total = 0;
      let truncated = visible.length > wanted.length;
      const patches: FilePatch[] = files.map((f) => {
        const p = patchOf.get(f.path);
        if (f.hidden || p === undefined)
          return { path: f.path, patch: null, hidden: f.hidden, truncated: !f.hidden && !f.binary };
        const bytes = Buffer.byteLength(p);
        if (bytes > maxPatchBytes || total + bytes > maxDiffBytes) {
          truncated = true;
          return { path: f.path, patch: null, hidden: false, truncated: true };
        }
        total += bytes;
        return { path: f.path, patch: p, hidden: false, truncated: false };
      });
      return { stat: statOf(files), patches, truncated };
    },
  };
}
