// 3. Validate the input against the tool's schema.
import { clip } from "../../core/util.js";
import type { CallState, StepResult } from "./types.js";
import { CONTINUE } from "./types.js";

export function validateInput(s: CallState): StepResult {
  const parsed = s.tool.input.safeParse(s.call.input);
  if (!parsed.success)
    return { status: "error", message: `Invalid input: ${clip(parsed.error.message, 600)}` };
  s.input = parsed.data;
  s.execInput = parsed.data;
  return CONTINUE;
}
