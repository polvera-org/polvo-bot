// 7. Output: validate, redact, wrap what came from outside, cut.
import { clip } from "@polvo/base";
import type { ToolDef, ToolOutcome } from "@polvo/kernel";

import type { SecretRedactor } from "../../redact/index.js";
import { untrustedBlock } from "../untrusted.js";
import { MAX_TOOL_TEXT } from "./types.js";

/** What a tool's `execute` resolves to, before it is checked. */
export type ToolResult = Awaited<ReturnType<ToolDef["execute"]>>;

export function cutText(text: string): string {
  if (text.length <= MAX_TOOL_TEXT) return text;
  return `${text.slice(0, MAX_TOOL_TEXT)}\n[The result was ${text.length} characters; the rest was cut.]`;
}

export function shapeOutput(
  tool: ToolDef,
  result: ToolResult,
  redactor: SecretRedactor,
): ToolOutcome {
  const output = tool.output.safeParse(result.output);
  if (!output.success)
    return {
      status: "error",
      // The message can quote the output: redacted whole, then cut.
      message: `The tool returned an invalid output: ${clip(redactor.redact(output.error.message), 600)}`,
    };
  const clean: unknown = redactor.redactJson(output.data);
  const json = JSON.stringify(clean) ?? "null";
  const costMicrousd = Math.max(0, Math.round(result.costMicrousd ?? 0));
  return {
    status: "ok",
    output: clean,
    text: cutText(tool.untrusted ? untrustedBlock(tool.name, json) : json),
    costMicrousd,
  };
}
