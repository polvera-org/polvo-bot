// The settings of `POLVO_ISOLATION=sandcrab`: where the Sandcrab server listens, which template a
// run's sandbox is made from, and the owner label that tells this install's sandboxes apart. The
// defaults match deploy/sandcrab (server.toml, templates/polvo). The mount roots are not a
// setting: they follow the data folder and the harness root (`sandcrabMountRoots`).
import path from "node:path";

import type { IsolationMode } from "./isolation.js";
import type { Reader } from "./read.js";

export interface SandcrabSettings {
  /** `POLVO_SANDCRAB_SOCKET`: the server's socket, an absolute path. */
  socketPath: string;
  /** `POLVO_SANDCRAB_TEMPLATE`: the template every run's sandbox is made from. */
  template: string;
  /**
   * `POLVO_SANDCRAB_OWNER`: the `polvo.owner` label on every sandbox this install makes; recovery
   * at start and the stop destroy every sandbox with it. Two stacks on one server must set two
   * owners: the default is the same for every install, since no per-install id reaches the API
   * (the data folder's path is the same in every container).
   */
  owner: string;
}

export const SANDCRAB_DEFAULTS: SandcrabSettings = {
  socketPath: "/run/sandcrab-server/server.sock",
  template: "polvo",
  owner: "polvo",
};

const NAMES = ["POLVO_SANDCRAB_SOCKET", "POLVO_SANDCRAB_TEMPLATE", "POLVO_SANDCRAB_OWNER"] as const;
/** A template name or a label value polvo writes: plain, short, no white space. */
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/**
 * The settings when `mode` is `sandcrab`, else null. A setting given with another mode is ignored,
 * with a warning.
 */
export function sandcrabFrom(
  r: Reader,
  mode: IsolationMode,
  problems: string[],
  warnings: string[],
): SandcrabSettings | null {
  if (mode !== "sandcrab") {
    const set = NAMES.filter((n) => r.str(n) !== null);
    if (set.length)
      warnings.push(`${set.join(", ")} ${set.length === 1 ? "is" : "are"} ignored: POLVO_ISOLATION is not sandcrab.`);
    return null;
  }
  const socketPath = r.str("POLVO_SANDCRAB_SOCKET") ?? SANDCRAB_DEFAULTS.socketPath;
  if (!path.isAbsolute(socketPath) || path.normalize(socketPath) !== socketPath)
    problems.push(`POLVO_SANDCRAB_SOCKET must be a plain absolute path (got "${socketPath}").`);
  const template = r.str("POLVO_SANDCRAB_TEMPLATE") ?? SANDCRAB_DEFAULTS.template;
  if (!PLAIN.test(template))
    problems.push(`POLVO_SANDCRAB_TEMPLATE must be a template name: letters, digits, ".", "_" and "-" (got "${template}").`);
  const owner = r.str("POLVO_SANDCRAB_OWNER") ?? SANDCRAB_DEFAULTS.owner;
  if (!PLAIN.test(owner))
    problems.push(`POLVO_SANDCRAB_OWNER must be letters, digits, ".", "_" and "-", at most 63 (got "${owner}").`);
  return { socketPath, template, owner };
}
