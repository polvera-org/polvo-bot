// 2. Grants: the tool by name, then every credential its slots resolve to (AGT-5).
import type { CallState, StepResult } from "./types.js";
import { CONTINUE, refused } from "./types.js";

export async function checkGrants(s: CallState): Promise<StepResult> {
  const { tool, call } = s;
  if (!call.grants.tools.includes(tool.name))
    return refused("grant", `The tool "${tool.name}" is not granted to this agent.`);
  const slots = tool.credentialSlots ?? [];
  if (slots.length === 0) return CONTINUE;
  const check = await s.deps.credentials.checkGrant(s.space, {
    pluginId: s.pluginId,
    slots,
    granted: call.grants.credentials,
  });
  if (!check.ok)
    return refused(
      "grant",
      `The tool "${tool.name}" needs a credential that is not granted: ${check.missing.join(", ")}.`,
    );
  return CONTINUE;
}
