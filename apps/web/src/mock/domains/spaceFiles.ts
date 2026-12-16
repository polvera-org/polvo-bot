import {
  avatarSeedOf,
  isHtmlPreviewPath,
  isSpaceFilesPathAllowed,
  SPACE_FILES_WRITE_MAX_BYTES,
  spaceFilesWriteBody,
  type SpaceFilesDeleteDto,
  type SpaceFilesFileDto,
  type SpaceFilesRoot,
  type SpaceFilesRootsDto,
  type SpaceFilesTreeDto,
} from "@polvo/shared";

import {
  memoryCutOf,
  rootFiles,
  spaceFile,
  spaceTree,
  textNode,
  type Node,
} from "../fixtures/spaceFiles";
import { HttpError, parse, route, type MockContext } from "../http";
import { T, type AgentRow, type SpaceRow } from "../types";
import { inSpace } from "./util";

/**
 * `GET|PUT|DELETE /api/space-files/*`: the space's own polvo files
 * (`docs/plans/folders-tab.plan.mdx`, "The space's own root"). Roots are shared knowledge, then
 * the space's live agents by name. Labels come from the mock's agents; no body carries an id. Same
 * refusals as the API: status, `details.reason` and message
 * (`packages/engine/src/runs/space-files.ts`), and a member's save or delete is 403. The seed files
 * are in `fixtures/spaceFiles.ts`; an edit or a delete is a row of `space_file_edits` on top of
 * them, so it survives a reload and `reset()` drops it.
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
function open(
  ctx: MockContext,
  given?: string,
): { root: SpaceFilesRoot; path: string; sub: string } {
  const path = given ?? ctx.query.get("path") ?? "";
  if (!isSpaceFilesPathAllowed(path)) {
    throw new HttpError("validation_error", "That path is not allowed.", { reason: "not_allowed" });
  }
  const slash = path.indexOf("/");
  const handle = slash === -1 ? path : path.slice(0, slash);
  const root = roots(ctx).find((r) => r.handle === handle);
  if (!root) {
    throw new HttpError("not_found", "That folder does not exist.", { reason: "not_found" });
  }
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

const missing = () =>
  new HttpError("not_found", "That path does not exist.", { reason: "not_found" });
/** A read of a root, or of a folder as a file and a file as a folder: the API's plain 400. */
const badPath = () =>
  new HttpError("validation_error", "That path is not allowed.", { reason: "invalid" });

/** A save's or a delete's refusal, as the engine words it; all but `conflict` are 400. */
const REFUSALS = {
  conflict: "The file changed since you opened it. Reload it and try again.",
  too_large: "That file is too large to edit here.",
  binary: "That file is not text, so it cannot be edited here.",
  redacted: "That file holds a hidden value, so it cannot be edited here.",
  encoding: "That file is not plain UTF-8 text, so saving it here could change it.",
  line_endings: "That file has Windows line endings, so saving it here would change every line.",
  is_root: "A root folder cannot be changed or deleted.",
  not_a_file: "That is not a file.",
  has_hidden: "This folder holds hidden or protected files, so it cannot be deleted here.",
} as const;
const refusal = (reason: keyof typeof REFUSALS) =>
  new HttpError(reason === "conflict" ? "conflict" : "validation_error", REFUSALS[reason], {
    reason,
  });

/** Saves and deletes are the space owner's: a member is refused, as `requireSpaceOwner`. */
function requireOwner(ctx: MockContext, message: string) {
  if (ctx.db.table<SpaceRow>(T.spaces).get(ctx.space())?.role === "member") {
    throw new HttpError("forbidden", message);
  }
}

/** sha256 hex of the text's UTF-8 bytes, as the API's `version`. */
async function versionOf(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function readFile(ctx: MockContext, given?: string): Promise<SpaceFilesFileDto> {
  const { root, path, sub } = open(ctx, given);
  if (sub === "") throw badPath();
  const got = spaceFile(filesOf(ctx, root), sub);
  if (!got.ok) throw got.reason === "not_a_file" ? badPath() : missing();
  const version =
    got.editable && got.content.kind === "text" ? await versionOf(got.content.text) : null;
  // an agent's own MEMORY.md past what loads into a conversation, as the engine's
  const body =
    root.kind === "agent" && sub === "MEMORY.md" ? filesOf(ctx, root)[sub]?.text : undefined;
  const memoryCut = body === undefined ? null : memoryCutOf(body);
  return {
    path,
    root,
    bytes: got.bytes,
    content: got.content,
    editable: got.editable,
    version,
    ...(got.readOnlyReason ? { readOnlyReason: got.readOnlyReason } : {}),
    ...(memoryCut ? { memoryCut } : {}),
  };
}

export const routes = [
  route("GET", "/space-files/roots", (ctx): SpaceFilesRootsDto => ({ roots: roots(ctx) })),

  route("GET", "/space-files/tree", (ctx): SpaceFilesTreeDto => {
    const { root, path, sub } = open(ctx);
    const got = spaceTree(filesOf(ctx, root), root.handle, sub);
    if (!got.ok) throw got.reason === "not_a_folder" ? badPath() : missing();
    return { path, root, entries: got.entries, total: got.total, truncated: got.truncated };
  }),

  route("GET", "/space-files/file", (ctx) => readFile(ctx)),

  /** An .html page's text for its sandboxed preview, as the API serves it; nothing else. */
  route("GET", "/space-files/raw", async (ctx) => {
    const file = await readFile(ctx);
    if (!isHtmlPreviewPath(file.path) || file.content.kind !== "text") throw missing();
    const body = new TextEncoder().encode(file.content.text);
    return new Response(new Blob([body], { type: "text/html; charset=utf-8" }), {
      headers: { "content-type": "text/html; charset=utf-8", "content-length": String(body.length) },
    });
  }),

  route("PUT", "/space-files/file", async (ctx): Promise<SpaceFilesFileDto> => {
    const body = parse(spaceFilesWriteBody, ctx.body);
    requireOwner(ctx, "Only the space's owner can edit these files.");
    const { root, sub } = open(ctx, body.path);
    if (sub === "") throw refusal("is_root");
    const got = spaceFile(filesOf(ctx, root), sub);
    if (!got.ok) throw got.reason === "not_a_file" ? refusal("not_a_file") : missing();
    if (got.content.kind === "binary") throw refusal("binary");
    if (got.content.kind !== "text") throw refusal("too_large");
    if (got.readOnlyReason) throw refusal(got.readOnlyReason);
    if ((await versionOf(got.content.text)) !== body.version) throw refusal("conflict");
    if (new TextEncoder().encode(body.text).length > SPACE_FILES_WRITE_MAX_BYTES) {
      throw refusal("too_large");
    }
    const id = editId(ctx, root, sub);
    if (edits(ctx).get(id)) edits(ctx).update(id, { text: body.text });
    else edits(ctx).insert({ id, text: body.text });
    return readFile(ctx, body.path);
  }),

  route("DELETE", "/space-files/file", (ctx): SpaceFilesDeleteDto => {
    requireOwner(ctx, "Only the space's owner can delete these files.");
    const { root, path, sub } = open(ctx);
    if (sub === "") throw refusal("is_root");
    const files = filesOf(ctx, root);
    const inside = Object.keys(files).filter((p) => p.startsWith(`${sub}/`));
    const gone = files[sub] ? [sub] : inside;
    if (gone.length === 0) throw missing();
    if (!files[sub] && inside.some((p) => files[p]?.hidden)) throw refusal("has_hidden");
    for (const p of gone) {
      const id = editId(ctx, root, p);
      if (edits(ctx).get(id)) edits(ctx).update(id, { text: null });
      else edits(ctx).insert({ id, text: null });
    }
    return { path, kind: files[sub] ? "file" : "folder" };
  }),
];
