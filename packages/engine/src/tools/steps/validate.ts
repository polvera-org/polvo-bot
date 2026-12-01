// 3. Validate the input against the tool's schema.
import { clip } from "@polvo/base";

import type { CallState, StepResult } from "./types.js";
import { CONTINUE } from "./types.js";

export function validateInput(s: CallState): StepResult {
  const parsed = s.tool.input.safeParse(s.call.input);
  if (!parsed.success)
    // The message can quote the input: redacted whole, then cut.
    return {
      status: "error",
      message: `Invalid input: ${clip(s.deps.redactor.redact(parsed.error.message), 600)}`,
    };
  s.input = parsed.data;
  s.execInput = parsed.data;
  return CONTINUE;
}
