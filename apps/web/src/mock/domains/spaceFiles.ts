import {
  avatarSeedOf,
  isSpaceFilesPathAllowed,
  SPACE_FILES_WRITE_MAX_BYTES,
  spaceFilesWriteBody,
  type SpaceFilesDeleteDto,
  type SpaceFilesFileDto,
  type SpaceFilesRoot,
  type SpaceFilesRootsDto,
  type SpaceFilesTreeDto,
} from "@polvo/shared";

import { rootFiles, spaceFile, spaceTree, textNode, type Node } from "../fixtures/spaceFiles";
import { HttpError, parse, route, type MockContext } from "../http";
import { T, type AgentRow } from "../types";
import { inSpace } from "./util";

/**
 * `GET|PUT|DELETE /api/space-files/*`: the space's own polvo files
 * (`docs/plans/folders-tab.plan.mdx`, "The space's own root"). Roots are shared knowledge, then
 * the space's live agents by name. Labels come from the mock's agents; no body carries an id. Same
 * refusals as the API. The seed files are in `fixtures/spaceFiles.ts`; an edit or a delete is a
 * row of `space_file_edits` on top of them, so it survives a reload and `reset()` drops it.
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
    .map((a): SpaceFilesRoot => ({
      handle: a.slug,
      kind: "agent",
      label: a.name,
      avatarSeed: avatarSeedOf(a),
    }));
  return [SHARED, ...agents];
}

/** The root and the path inside it, after the refusals every route shares. */
function open(ctx: MockContext, given?: string): { root: SpaceFilesRoot; path: string; sub: string } {
  const path = given ?? ctx.query.get("path") ?? "";
  if (!isSpaceFilesPathAllowed(path)) {
    throw new HttpError("validation_error", "That path is not allowed", { reason: "not_allowed" });
  }
  const slash = path.indexOf("/");
  const handle = slash === -1 ? path : path.slice(0, slash);
  const root = roots(ctx).find((r) => r.handle === handle);
  if (!root) throw new HttpError("not_found", "That folder not found");
  return { root, path, sub: slash === -1 ? "" : path.slice(slash + 1) };
}

/** One saved change: the file's new text, or null when it was deleted. */
interface EditRow {
  id: string;
  text: string | null;
}
const EDITS = "space_file_edits";
const edits = (ctx: MockContext) => ctx.db.table<EditRow>(EDITS);
const editId = (ctx: MockContext, root: SpaceFilesRoot, sub: string) =>
  `${ctx.space()}|${root.handle}|${sub}`;

/** A root's files as they are now: the seed, then every saved edit and delete. */
function filesOf(ctx: MockContext, root: SpaceFilesRoot): Record<string, Node> {
  const files = rootFiles(root.kind, root.label);
  const prefix = `${ctx.space()}|${root.handle}|`;
  for (const e of edits(ctx).where((r) => r.id.startsWith(prefix))) {
    const sub = e.id.slice(prefix.length);
    if (e.text === null) delete files[sub];
    else files[sub] = textNode(e.text);
  }
  return files;
}

const missing = (what: string) => new HttpError("not_found", `${what} not found`);
const notAFile = () =>
  new HttpError("conflict", "That is a folder, not a file", { reason: "not_a_file" });

/** sha256 hex of the text's UTF-8 bytes, as the API's `version`. */
async function versionOf(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readFile(ctx: MockContext, given?: string): Promise<SpaceFilesFileDto> {
  const { root, path, sub } = open(ctx, given);
  if (sub === "") throw notAFile();
  const got = spaceFile(filesOf(ctx, root), sub);
  if (!got.ok) {
    if (got.reason === "not_a_file") throw notAFile();
    throw missing("That file");
  }
  const version =
    got.editable && got.content.kind === "text" ? await versionOf(got.content.text) : null;
  return { path, root, bytes: got.bytes, content: got.content, editable: got.editable, version };
}

export const routes = [
  route("GET", "/space-files/roots", (ctx): SpaceFilesRootsDto => ({ roots: roots(ctx) })),

  route("GET", "/space-files/tree", (ctx): SpaceFilesTreeDto => {
    const { root, path, sub } = open(ctx);
    const got = spaceTree(filesOf(ctx, root), root.handle, sub);
    if (!got.ok) {
      if (got.reason === "not_a_folder") {
        throw new HttpError("conflict", "That is a file, not a folder", { reason: "not_a_folder" });
      }
      throw missing("That folder");
    }
    return { path, root, entries: got.entries, total: got.total, truncated: got.truncated };
  }),

  route("GET", "/space-files/file", (ctx) => readFile(ctx)),

  route("PUT", "/space-files/file", async (ctx): Promise<SpaceFilesFileDto> => {
    const body = parse(spaceFilesWriteBody, ctx.body);
    const now = await readFile(ctx, body.path);
    if (!now.editable || now.version === null) {
      throw new HttpError("conflict", "This file can't be edited here", { reason: "not_editable" });
    }
    if (now.version !== body.version) {
      throw new HttpError("conflict", "The file changed since you opened it", {
        reason: "changed",
      });
    }
    if (new TextEncoder().encode(body.text).length > SPACE_FILES_WRITE_MAX_BYTES) {
      throw new HttpError("validation_error", "That text is too large to save", {
        reason: "too_large",
      });
    }
    const { root, sub } = open(ctx, body.path);
    const id = editId(ctx, root, sub);
    if (edits(ctx).get(id)) edits(ctx).update(id, { text: body.text });
    else edits(ctx).insert({ id, text: body.text });
    return readFile(ctx, body.path);
  }),

  route("DELETE", "/space-files/file", (ctx): SpaceFilesDeleteDto => {
    const { root, path, sub } = open(ctx);
    if (sub === "") {
      throw new HttpError("validation_error", "A root folder can't be deleted", { reason: "root" });
    }
    const files = filesOf(ctx, root);
    const inside = Object.keys(files).filter((p) => p.startsWith(`${sub}/`));
    const gone = files[sub] ? [sub] : inside;
    if (gone.length === 0) throw missing("That file");
    for (const p of gone) {
      const id = editId(ctx, root, p);
      if (edits(ctx).get(id)) edits(ctx).update(id, { text: null });
      else edits(ctx).insert({ id, text: null });
    }
    return { path, kind: files[sub] ? "file" : "folder" };
  }),
];
