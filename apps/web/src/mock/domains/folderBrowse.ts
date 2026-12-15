import { FOLDER_BROWSE_MAX, type FolderBrowseDto } from "@polvo/shared";

import { HttpError, route } from "../http";
import { T, type SpaceRow } from "../types";

/**
 * `GET /api/workspaces/browse`: the folder picker of "A folder I have" (#626), over a small made-up
 * disk. Same rules as the API: folders only, dot-folders on request, and the sensitive ones
 * (`.ssh`, `.gnupg`, `.aws`) never listed nor opened. No file of the demo disk is ever listed.
 */

export const DEMO_HOME = "/home/you";

/** Every folder of the demo disk, absolute. Files are not in it: the picker never shows them. */
const DEMO_FOLDERS = [
  "/home",
  "/opt",
  "/srv",
  "/srv/projects",
  "/srv/projects/shop",
  DEMO_HOME,
  `${DEMO_HOME}/.config`,
  `${DEMO_HOME}/.config/polvo`,
  `${DEMO_HOME}/.local`,
  `${DEMO_HOME}/.ssh`,
  `${DEMO_HOME}/.gnupg`,
  `${DEMO_HOME}/.aws`,
  `${DEMO_HOME}/Documents`,
  `${DEMO_HOME}/Documents/Recipes`,
  `${DEMO_HOME}/Pictures`,
  `${DEMO_HOME}/work`,
  `${DEMO_HOME}/work/website`,
  `${DEMO_HOME}/work/website/src`,
  `${DEMO_HOME}/work/polvera-book`,
  `${DEMO_HOME}/work/zine-notes`,
  `${DEMO_HOME}/work/My Site`,
];
const SENSITIVE = new Set([".ssh", ".gnupg", ".aws"]);

const isSensitive = (p: string) => p.split("/").some((s) => SENSITIVE.has(s.toLowerCase()));
const parentOf = (p: string) => (p === "/" ? null : p.slice(0, p.lastIndexOf("/")) || "/");
const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** `~`, `..` and trailing slashes, as the API resolves them. */
function resolve(raw: string): string {
  const abs = raw === "~" || raw.startsWith("~/") ? DEMO_HOME + raw.slice(1) : raw;
  const parts: string[] = [];
  for (const s of abs.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === "..") parts.pop();
    else parts.push(s);
  }
  return `/${parts.join("/")}`;
}

export const routes = [
  route("GET", "/workspaces/browse", (ctx): FolderBrowseDto => {
    if (ctx.db.table<SpaceRow>(T.spaces).get(ctx.space())?.role === "member")
      throw new HttpError(
        "forbidden",
        "Only the space's owner can look at folders on this computer.",
      );
    const raw = (ctx.query.get("path") ?? "").trim();
    const showHidden = ["1", "true"].includes(ctx.query.get("showHidden") ?? "");
    if (raw && !raw.startsWith("/") && !raw.startsWith("~"))
      throw new HttpError(
        "validation_error",
        "Give a full path, like /home/you/work, or one that starts with ~.",
        {
          reason: "not_absolute",
        },
      );
    const at = raw ? resolve(raw) : DEMO_HOME;
    if (isSensitive(at))
      throw new HttpError(
        "forbidden",
        "polvo never opens that folder: it holds keys or passwords.",
        { reason: "sensitive" },
      );
    if (at !== "/" && !DEMO_FOLDERS.includes(at))
      throw new HttpError("not_found", `There is no folder at ${at}.`);
    const folders = DEMO_FOLDERS.filter((p) => parentOf(p) === at && !isSensitive(p))
      .filter((p) => showHidden || !nameOf(p).startsWith("."))
      .map((p) => ({ name: nameOf(p), path: p }))
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
      );
    return {
      path: at,
      parent: parentOf(at),
      home: DEMO_HOME,
      folders: folders.slice(0, FOLDER_BROWSE_MAX),
      truncated: folders.length > FOLDER_BROWSE_MAX,
    };
  }),
];
