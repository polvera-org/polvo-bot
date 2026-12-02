// `POLVO_ISOLATION` and what hangs off it: the unsafe acknowledgement, the workspace container
// marker and `POLVO_REQUIRE_ISOLATION`. The server's rule (`isolationFrom`) is strict; the ops
// CLI reads a partial env by hand and uses the lenient `isolationOf`.
import type { Env, Reader } from "./read.js";

/** The walls every package reads: `users` (per-space OS users) or `none`. */
export type Isolation = "none" | "users";
/**
 * `POLVO_ISOLATION` as written. `sandcrab` is `users` (the pools, the firewall, the holds, every
 * process that is not a harness run on the local launcher) plus each harness run in a Sandcrab
 * sandbox of its own, as the space's uid (`config/sandcrab.ts`, `src/sandcrab.ts`).
 */
export type IsolationMode = Isolation | "sandcrab";

/** The mode a parsed config runs in: `sandcrab` when its Sandcrab settings are there. */
export function isolationModeOf(c: { isolation: Isolation; sandcrab?: object | null }): IsolationMode {
  return c.sandcrab ? "sandcrab" : c.isolation;
}

/** The acknowledgement `POLVO_ISOLATION=none` needs. Nothing in the repository sets it. */
export const UNSAFE_NO_ISOLATION = "POLVO_UNSAFE_NO_ISOLATION";

/**
 * The one definition of "this process runs in the workspace container": the entrypoint sets
 * `POLVO_WORKSPACE=container` only after it loaded the firewall (design 3.1, step 5). A marker, not
 * a proof: the boot self-test is the proof.
 */
export function isWorkspaceContainer(env: Env): boolean {
  return env.POLVO_WORKSPACE?.trim() === "container";
}

/**
 * `POLVO_ISOLATION` for the ops CLI (`polvo verify`), which must not fail on a missing
 * acknowledgement: `none` (trimmed) is none, anything else is users.
 */
export function isolationOf(raw: string | undefined): Isolation {
  return raw?.trim() === "none" ? "none" : "users";
}

/**
 * `POLVO_ISOLATION`. Unset: `users`, on every install. `sandcrab` is `users` with harness runs in
 * Sandcrab sandboxes (`mode`); everything `users` needs, it needs. `none` runs every agent as this
 * OS user, with its files, its logins and its network, so it is refused unless
 * `POLVO_UNSAFE_NO_ISOLATION=1` says the owner means it; inside the workspace container it is
 * refused even then, since the container exists to isolate. The flag has no effect with `users`
 * or `sandcrab`. `valid`: the value itself was readable (an unreadable one is not also reported as
 * a missing pool).
 */
export function isolationFrom(
  r: Reader,
  container: boolean,
  problems: string[],
): { isolation: Isolation; mode: IsolationMode; valid: boolean } {
  const raw = r.str("POLVO_ISOLATION");
  const ack = r.str(UNSAFE_NO_ISOLATION);
  if (ack !== null && ack !== "0" && ack !== "1")
    problems.push(`${UNSAFE_NO_ISOLATION} must be 1 or 0 (got "${ack}").`);
  if (raw === null || raw === "users") return { isolation: "users", mode: "users", valid: true };
  if (raw === "sandcrab") return { isolation: "users", mode: "sandcrab", valid: true };
  if (raw !== "none") {
    problems.push(
      `POLVO_ISOLATION must be "users", "sandcrab" or "none" (got "${raw}"). Leave it unset for "users".`,
    );
    return { isolation: "users", mode: "users", valid: false };
  }
  if (container)
    problems.push(
      "POLVO_ISOLATION=none is refused inside the workspace container: the container exists to keep agents apart. Remove it (the default is users).",
    );
  else if (ack !== "1")
    problems.push(
      `POLVO_ISOLATION=none is unsafe: every agent runs as this OS user, with its files, its logins and its network, and no wall between spaces. Remove it to run isolated (the default), or set ${UNSAFE_NO_ISOLATION}=1 as well if you mean it.`,
    );
  return { isolation: "none", mode: "none", valid: true };
}

/** `POLVO_REQUIRE_ISOLATION`: 1 or 0, default 0. 1 makes sense only with `users` isolation. */
export function requireIsolationFrom(r: Reader, isolation: Isolation, problems: string[]): boolean {
  const on = r.flag("POLVO_REQUIRE_ISOLATION");
  if (on && isolation === "none")
    problems.push("POLVO_REQUIRE_ISOLATION=1 needs POLVO_ISOLATION=users: with none there is no wall to require.");
  return on;
}
