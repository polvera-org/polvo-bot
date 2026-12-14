import {
  avatarSeedOf,
  isSpaceFilesPathAllowed,
  type SpaceFilesFileDto,
  type SpaceFilesRoot,
  type SpaceFilesRootsDto,
  type SpaceFilesTreeDto,
} from "@polvo/shared";

import { FORMER_HANDLE, FORMER_SPACES, rootFiles, spaceFile, spaceTree } from "../fixtures/spaceFiles";
import { HttpError, route, type MockContext } from "../http";
import { T, type AgentRow } from "../types";
import { inSpace } from "./util";

/**
 * `GET /api/space-files/roots|tree|file`: the space's own polvo files, read only
 * (`docs/plans/folders-tab.plan.mdx`, "The space's own root"). Roots are shared knowledge, then
 * the space's agents by name, then a former agent. Labels come from the mock's agents; no body
 * carries an id. Same refusals as the API. The files are in `fixtures/spaceFiles.ts`.
 */

const SHARED: SpaceFilesRoot = {
  handle: "shared",
  kind: "shared",
  label: "Shared knowledge",
  avatarSeed: null,
};

function roots(ctx: MockContext): SpaceFilesRoot[] {
  const agents = inSpace<AgentRow>(ctx, T.agents)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      (a): SpaceFilesRoot => ({
        handle: a.slug,
        kind: "agent",
        label: a.name,
        avatarSeed: avatarSeedOf(a),
      }),
    );
  const former: SpaceFilesRoot[] = FORMER_SPACES.has(ctx.space())
    ? [{ handle: FORMER_HANDLE, kind: "former", label: "Former agent", avatarSeed: null }]
    : [];
  return [SHARED, ...agents, ...former];
}

/** The root and the path inside it, after the refusals every route shares. */
function open(ctx: MockContext): { root: SpaceFilesRoot; path: string; sub: string } {
  const path = ctx.query.get("path") ?? "";
  if (!isSpaceFilesPathAllowed(path)) {
    throw new HttpError("validation_error", "That path is not allowed", { reason: "not_allowed" });
  }
  const slash = path.indexOf("/");
  const handle = slash === -1 ? path : path.slice(0, slash);
  const root = roots(ctx).find((r) => r.handle === handle);
  if (!root) throw new HttpError("not_found", "That folder not found");
  return { root, path, sub: slash === -1 ? "" : path.slice(slash + 1) };
}

const filesOf = (root: SpaceFilesRoot) => rootFiles(root.kind, root.label);
const missing = (what: string) => new HttpError("not_found", `${what} not found`);

export const routes = [
  route("GET", "/space-files/roots", (ctx): SpaceFilesRootsDto => ({ roots: roots(ctx) })),

  route("GET", "/space-files/tree", (ctx): SpaceFilesTreeDto => {
    const { root, path, sub } = open(ctx);
    const got = spaceTree(filesOf(root), root.handle, sub);
    if (!got.ok) {
      if (got.reason === "not_a_folder") {
        throw new HttpError("conflict", "That is a file, not a folder", { reason: "not_a_folder" });
      }
      throw missing("That folder");
    }
    return { path, root, entries: got.entries, total: got.total, truncated: got.truncated };
  }),

  route("GET", "/space-files/file", (ctx): SpaceFilesFileDto => {
    const { root, path, sub } = open(ctx);
    if (sub === "") {
      throw new HttpError("conflict", "That is a folder, not a file", { reason: "not_a_file" });
    }
    const got = spaceFile(filesOf(root), sub);
    if (!got.ok) {
      if (got.reason === "not_a_file") {
        throw new HttpError("conflict", "That is a folder, not a file", { reason: "not_a_file" });
      }
      throw missing("That file");
    }
    return { path, root, bytes: got.bytes, content: got.content };
  }),
];
