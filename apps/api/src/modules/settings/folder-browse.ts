// The folder picker of "A folder I have" (#626): the folders of one folder on the computer running
// polvo, for the owner to walk to the one to add. Folders only, never a file; dot-folders only when
// asked; sensitive folders (`.ssh`, `.gnupg`, `.aws`, ... the workspaces package's one list) neither
// listed nor opened, by the path asked for or by where a link lands.
import type { Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { FOLDER_BROWSE_MAX } from "@polvo/shared";
import type { FolderBrowseDto, FolderBrowseEntryDto } from "@polvo/shared";
import { isSensitiveDir } from "@polvo/workspaces";

import { ApiError, invalid } from "../../http/errors.js";
import { expandHome, homeDir, type HostDirs } from "./folders.js";

const sensitive = () =>
  new ApiError("forbidden", "polvo never opens that folder: it holds keys or passwords.", { reason: "sensitive" });

/** A failed read of `p`, in the screen's words. */
function problem(err: unknown, p: string): ApiError {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") return new ApiError("not_found", `There is no folder at ${p}.`);
  if (code === "ENOTDIR") return invalid(`${p} is a file, not a folder.`, { reason: "not_a_folder" });
  if (code === "EACCES" || code === "EPERM") return new ApiError("forbidden", `polvo can't read ${p}.`, { reason: "unreadable" });
  return invalid(`polvo couldn't open ${p}.`, { reason: "unreadable" });
}

/** By name as people read it: case and accents aside, numbers by value. */
const byName = (a: FolderBrowseEntryDto, b: FolderBrowseEntryDto) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/** One entry as a folder to list, or null: files, sensitive places and links to either are left out. */
async function folderOf(dir: string, d: Dirent): Promise<FolderBrowseEntryDto | null> {
  const full = path.join(dir, d.name);
  if (isSensitiveDir(full)) return null;
  if (d.isDirectory()) return { name: d.name, path: full };
  if (!d.isSymbolicLink()) return null;
  // A link is judged by where it lands, and listed with that real path (a folder is added by it).
  // ignore: a dangling, looping or unreadable link is no folder to offer
  const target = await realpath(full).catch(() => null);
  if (!target || isSensitiveDir(target)) return null;
  // ignore: the same, for a target that went away between the two reads
  const st = await stat(target).catch(() => null);
  return st?.isDirectory() ? { name: d.name, path: target } : null;
}

/** `GET /api/workspaces/browse`: `raw` absolute or `~`; unset or blank is the home folder. */
export async function browseFolders(raw: string | undefined, showHidden: boolean, env: HostDirs = {}): Promise<FolderBrowseDto> {
  const home = path.resolve(homeDir(env));
  const asked = raw?.trim() ? expandHome(raw.trim(), env) : home;
  if (asked.includes("\0") || !path.isAbsolute(asked))
    throw invalid("Give a full path, like /home/you/work, or one that starts with ~.", { reason: "not_absolute" });
  const lexical = path.resolve(asked);
  if (isSensitiveDir(lexical)) throw sensitive();
  let real: string;
  try {
    real = await realpath(lexical);
  } catch (err) {
    throw problem(err, lexical);
  }
  if (isSensitiveDir(real)) throw sensitive();
  let entries: Dirent[];
  try {
    entries = await readdir(real, { withFileTypes: true });
  } catch (err) {
    throw problem(err, real);
  }
  const shown = entries.filter((d) => showHidden || !d.name.startsWith("."));
  const folders = (await Promise.all(shown.map((d) => folderOf(real, d)))).filter((f) => f !== null).sort(byName);
  return {
    path: real,
    parent: real === path.parse(real).root ? null : path.dirname(real),
    home,
    folders: folders.slice(0, FOLDER_BROWSE_MAX),
    truncated: folders.length > FOLDER_BROWSE_MAX,
  };
}
