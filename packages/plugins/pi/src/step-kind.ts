// The kind of a pi tool call's row, from pi's tool name (tool-call-rows design 2.5). pi 1.8.0's
// built-ins are lowercase: read, bash, edit, write, grep, find, ls.
import { mcpToolName, type StepKind } from "@polvo/kernel";

const APP_PREFIX = mcpToolName("");

const KINDS: Readonly<Record<string, StepKind>> = {
  bash: "terminal",
  edit: "edit",
  write: "edit",
  read: "read",
  grep: "search",
  find: "search",
  ls: "search",
};

/** `mcp__polvo__*` is app; pi's own tools by the table; anything else other. */
export function piStepKind(name: string): StepKind {
  if (name.startsWith(APP_PREFIX)) return "app";
  return Object.hasOwn(KINDS, name) ? (KINDS[name] ?? "other") : "other";
}
