// An in-memory `AgentFiles`: the files of each agent's `memory` folder and of the space's `shared`
// one, set by the test. It keeps the service's shape (paths as `<root>/<names>`, refusals as
// answers, lines and hits) and the plain rules a caller can see: no `..`, no absolute path, no
// dot-name, no root of another agent. The real rules (links, run user, sensitive files, caps) are
// the engine's and `@polvo/workspaces`' and are tested there.
import type { SpaceRef } from "../kernel.js";
import type {
  AgentFileEntry,
  AgentFileHits,
  AgentFileListing,
  AgentFileRefusal,
  AgentFileRefused,
  AgentFileRoot,
  AgentFilesService,
  AgentFileText,
} from "../services.js";

export interface FakeAgentFiles extends AgentFilesService {
  /** Puts a file (`memory/notes.md` for this agent, `shared/INDEX.md` for the space). Binary: `\0` in it. */
  put(agentId: string | null, path: string, text: string): void;
  /** Makes the agent's `memory` root exist with no files (an agent that ran but wrote nothing). */
  touch(agentId: string): void;
  /** Every call, in order. */
  calls: { method: "roots" | "list" | "read" | "search"; spaceId: string; agentId: string; path?: string; query?: string }[];
}

const DEFAULT_LINES = 200;
const MAX_LINES = 500;
const MAX_HITS = 50;

export function createFakeAgentFiles(): FakeAgentFiles {
  /** agent id -> relative path -> text; "" is the shared folder. */
  const memory = new Map<string, Map<string, string>>();
  const shared = new Map<string, string>();
  const calls: FakeAgentFiles["calls"] = [];

  const folderOf = (agentId: string, root: AgentFileRoot) => (root === "shared" ? shared : memory.get(agentId));
  const refused = (reason: AgentFileRefusal, path: string): AgentFileRefused => ({ ok: false, reason, path });

  function parse(agentId: string, raw: string): { root: AgentFileRoot; rel: string } | AgentFileRefused | null {
    const p = raw.trim().replace(/^\.\//, "").replace(/\/+$/, "");
    if (!p) return null;
    if (p.startsWith("/") || p.includes("\\") || p.split("/").some((n) => n === ".." || n === "." || n === "" || n.startsWith(".")))
      return refused("not_allowed", raw.trim());
    const [root, ...rest] = p.split("/");
    if (root !== "memory" && root !== "shared") return refused("not_allowed", raw.trim());
    if (!folderOf(agentId, root)) return refused("not_found", raw.trim());
    return { root, rel: rest.join("/") };
  }

  const isFolder = (files: Map<string, string>, rel: string) =>
    rel === "" || [...files.keys()].some((k) => k.startsWith(`${rel}/`));

  const at = "2026-11-28T00:00:00.000Z";

  return {
    calls,
    put(agentId, path, text) {
      const [root, ...rest] = path.split("/");
      const rel = rest.join("/");
      if (root === "shared") shared.set(rel, text);
      else {
        if (!agentId) throw new Error("a memory file needs an agent");
        let m = memory.get(agentId);
        if (!m) memory.set(agentId, (m = new Map()));
        m.set(rel, text);
      }
    },
    touch(agentId) {
      if (!memory.has(agentId)) memory.set(agentId, new Map());
    },
    roots(space: SpaceRef, agentId) {
      calls.push({ method: "roots", spaceId: space.id, agentId });
      const out: AgentFileRoot[] = [];
      if (memory.has(agentId)) out.push("memory");
      if (shared.size) out.push("shared");
      return Promise.resolve(out);
    },
    list(space, agentId, path): Promise<AgentFileListing> {
      calls.push({ method: "list", spaceId: space.id, agentId, path });
      const p = parse(agentId, path);
      if (p === null) {
        const roots: AgentFileEntry[] = [];
        if (memory.has(agentId)) roots.push({ path: "memory", kind: "folder", bytes: null, modifiedAt: at });
        if (shared.size) roots.push({ path: "shared", kind: "folder", bytes: null, modifiedAt: at });
        return Promise.resolve({ ok: true, path: "", entries: roots, total: roots.length, truncated: false });
      }
      if ("ok" in p) return Promise.resolve(p);
      const files = folderOf(agentId, p.root)!;
      const label = [p.root, p.rel].filter(Boolean).join("/");
      if (files.has(p.rel)) return Promise.resolve(refused("not_a_folder", label));
      if (!isFolder(files, p.rel)) return Promise.resolve(refused("not_found", label));
      const prefix = p.rel ? `${p.rel}/` : "";
      const names = new Map<string, AgentFileEntry>();
      for (const [k, text] of files) {
        if (!k.startsWith(prefix)) continue;
        const [first, ...deeper] = k.slice(prefix.length).split("/");
        const full = `${p.root}/${prefix}${first}`;
        names.set(full, deeper.length
          ? { path: full, kind: "folder", bytes: null, modifiedAt: at }
          : { path: full, kind: "file", bytes: Buffer.byteLength(text), modifiedAt: at });
      }
      const entries = [...names.values()].sort((a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.path.localeCompare(b.path));
      return Promise.resolve({ ok: true, path: label, entries, total: entries.length, truncated: false });
    },
    read(space, agentId, path, o = {}): Promise<AgentFileText> {
      calls.push({ method: "read", spaceId: space.id, agentId, path });
      const p = parse(agentId, path);
      if (p === null) return Promise.resolve(refused("not_a_file", ""));
      if ("ok" in p) return Promise.resolve(p);
      const files = folderOf(agentId, p.root)!;
      const label = [p.root, p.rel].filter(Boolean).join("/");
      const text = files.get(p.rel);
      if (text === undefined) return Promise.resolve(refused(isFolder(files, p.rel) ? "not_a_file" : "not_found", label));
      if (text.includes("\0")) return Promise.resolve(refused("binary", label));
      const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
      const from = Math.max(1, Math.floor(o.fromLine ?? 1));
      const max = Math.max(1, Math.min(MAX_LINES, Math.floor(o.maxLines ?? DEFAULT_LINES)));
      const slice = lines.slice(from - 1, from - 1 + max);
      const toLine = from - 1 + slice.length;
      return Promise.resolve({
        ok: true,
        path: label,
        text: slice.join("\n"),
        fromLine: from,
        toLine,
        totalLines: lines.length,
        more: toLine < lines.length,
        bytes: Buffer.byteLength(text),
      });
    },
    search(space, agentId, query, o = {}): Promise<AgentFileHits> {
      calls.push({ method: "search", spaceId: space.id, agentId, query, ...(o.path ? { path: o.path } : {}) });
      const q = query.trim().toLowerCase();
      const p = parse(agentId, o.path ?? "");
      if (p && "ok" in p) return Promise.resolve(p);
      const places: [AgentFileRoot, string][] = p ? [[p.root, p.rel]] : [["memory", ""], ["shared", ""]];
      const cap = Math.min(MAX_HITS, o.maxHits ?? MAX_HITS);
      const hits: { path: string; line: number; text: string }[] = [];
      let truncated = false;
      for (const [root, rel] of places) {
        const files = folderOf(agentId, root);
        if (!files) continue;
        for (const [k, text] of files) {
          if (rel && !k.startsWith(`${rel}/`)) continue;
          if (text.includes("\0") || !q) continue;
          text.split("\n").forEach((line, n) => {
            if (!line.toLowerCase().includes(q)) return;
            if (hits.length >= cap) truncated = true;
            else hits.push({ path: `${root}/${k}`, line: n + 1, text: line });
          });
        }
      }
      return Promise.resolve({ ok: true, hits, truncated });
    },
  };
}
