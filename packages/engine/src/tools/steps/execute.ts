// 6. Execute, with a timeout. After an approval the tool acts on `ctx.approved.binding` (a tool
// with `confirm` reads it itself; one without gets it as its input). Then 7, the output.
// Always answers an outcome: a throw or a timeout becomes an error, keeping what it spent.
import type { ToolOutcome } from "@polvo/kernel";
import { spentOf } from "@polvo/kernel";

import { shapeOutput } from "./output.js";
import type { LiveCall } from "./types.js";

export async function executeTool(s: LiveCall): Promise<ToolOutcome> {
  const { deps, tool, ctx, abort } = s;
  let timer: NodeJS.Timeout | null = null;
  try {
    const result = await Promise.race([
      tool.execute(s.execInput, ctx),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          reject(
            new Error(`The tool did not finish within ${Math.round(deps.toolTimeoutMs / 1000)} s.`),
          );
        }, deps.toolTimeoutMs);
      }),
    ]);
    return shapeOutput(tool, result, deps.redactor);
  } catch (err) {
    // Paid calls made before the failure still cost money: the tool marks them (`withSpend`).
    const spent = spentOf(err);
    return {
      status: "error",
      message: deps.redactor.redactError(err),
      ...(spent > 0 ? { costMicrousd: spent } : {}),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
