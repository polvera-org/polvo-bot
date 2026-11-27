// Recovery at start: the sandboxes an earlier polvo of this install left behind, found by the
// owner label and destroyed. A crashed polvo's sandboxes also end by their TTL; this does not wait
// for it. Design: docs/plans/sandcrab-launcher.design.md, section 3.2.
import type { SandcrabClient } from "@sandcrab/sdk";

import { LABELS } from "./map.js";

export interface RecoveredSandboxes {
  /** Sandboxes listed with this owner's label (and made before `before`, when given). */
  found: number;
  /** Of those, destroyed now. One already gone counts here too. */
  destroyed: number;
  /** The ids of those a destroy failed for; their TTL ends them. */
  remaining: string[];
  /** The run ids (`polvo.run`) of the sandboxes found: runs that were still going. */
  runs: string[];
}

/**
 * Lists this owner's sandboxes and destroys each. `before`: only those made before it (this
 * process's start), so a sandbox the new launcher made is left alone. Rejects only when the list
 * cannot be had (not connected, the server refused); the caller logs it and goes on.
 */
export async function recoverSandboxes(
  client: Pick<SandcrabClient, "listSandboxes" | "sandbox">,
  o: { owner: string; before?: Date },
): Promise<RecoveredSandboxes> {
  const found = await client.listSandboxes({
    labels: { [LABELS.owner]: o.owner },
    ...(o.before ? { createdBefore: o.before } : {}),
  });
  const remaining: string[] = [];
  await Promise.all(
    found.map(async (info) => {
      try {
        await client.sandbox(info.sandbox_id).destroy();
      } catch {
        // ignore: counted in `remaining`; the sandbox's TTL ends it
        remaining.push(info.sandbox_id);
      }
    }),
  );
  const runs = found.map((i) => i.labels[LABELS.run]).filter((r): r is string => !!r);
  return { found: found.length, destroyed: found.length - remaining.length, remaining, runs };
}
