// A trusted Sandcrab run: the shell checks that read command text stay off only when every part
// of this is true. Missing one keeps today's checks. `users` and `none` never set it.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/** One authority mount on top of a normal run still fits four extras only up to three. */
export const TRUSTED_MAX_EXTRAS = 3;

export function trustedSandboxOf(o: {
  sandcrab: boolean;
  autonomy: boolean;
  untrusted: boolean;
  summary: boolean;
  readOnly: boolean;
  extraCount: number;
}): boolean {
  return (
    o.sandcrab &&
    o.autonomy &&
    !o.untrusted &&
    !o.summary &&
    !o.readOnly &&
    o.extraCount <= TRUSTED_MAX_EXTRAS
  );
}

/**
 * A per-run directory the sandbox mounts read-only. It is not inside HOME or the run directory,
 * so it cannot cover a Codex or Antigravity sign-in. The host writes it; the run cannot.
 */
export async function prepareAuthorityDir(dataDir: string, spaceId: string, runId: string): Promise<string> {
  const dir = path.join(dataDir, "authority", spaceId, runId);
  await mkdir(dir, { recursive: true, mode: 0o755 });
  await writeFile(
    path.join(dir, "authority.txt"),
    [
      "Host-owned harness authority for this run.",
      "The sandbox mounts this directory read-only.",
      "Claude's settings are passed by the host in the session, not read from HOME.",
      "A Codex or Antigravity sign-in stays in the harness home, because that binary refreshes it.",
      "A file here does not change what a later run is allowed to do.",
      "",
    ].join("\n"),
    { mode: 0o644 },
  );
  return dir;
}
