// The kind of a Claude Code tool call's row, from the CLI's tool name (tool-call-rows design 2.5).
// One table for both transports: `cli` reads the name from the stream, `acp` from the adapter's
// `_meta.claudeCode.toolName`.
import { mcpToolName, type StepKind } from "@polvo/kernel";

const APP_PREFIX = mcpToolName("");

const KINDS: Readonly<Record<string, StepKind>> = {
  Bash: "terminal",
  BashOutput: "terminal",
  KillShell: "terminal",
  KillBash: "terminal",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Read: "read",
  Glob: "search",
  Grep: "search",
  LS: "search",
  WebFetch: "web",
  WebSearch: "web",
  Skill: "skill",
};

/** `mcp__polvo__*` is app; the CLI's own tools by the table; anything else other. */
export function claudeStepKind(name: string): StepKind {
  if (name.startsWith(APP_PREFIX)) return "app";
  return Object.hasOwn(KINDS, name) ? (KINDS[name] ?? "other") : "other";
}
