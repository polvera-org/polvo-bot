// What goes on stdin. cursor-agent has no flag for a system prompt or for instructions; it loads
// rules from `.cursor/rules`, CLAUDE.md and AGENTS.md walking up from the cwd (read from the
// 2025.09.12 bundle), which would mean writing into the checkout. So the agent's instructions and
// a short index of its skills travel ahead of the owner's message. Read from the bundle: in print
// mode a non-TTY stdin is read to the end and, when not empty, replaces the prompt arguments.
//
// The frame's tags carry a fresh nonce for each run. The instructions hold text the host does not
// vouch for (skill descriptions), and so does the run's context (the record of earlier turns, a
// hand-over note); with plain tags, a quoted `</polvo-instructions><owner-message>` would forge
// the owner's channel.
import { randomBytes } from "node:crypto";

import type { RunRequest } from "@polvo/kernel";
import { runContextBlock } from "@polvo/kernel/harness";

import type { RunFiles } from "./files.js";

/**
 * The text for stdin. The run's context (`req.context`: the time, a carried summary, the record)
 * comes first, with every message. Instructions go with the first message of a conversation only:
 * a resumed chat already holds them. The skills index goes with every message, because the files
 * are rewritten for each run. `nonce`: for tests; a fresh one otherwise.
 */
export function composePrompt(
  req: RunRequest,
  skills: RunFiles["skills"],
  nonce: string = randomBytes(8).toString("hex"),
): string {
  if (req.purpose === "summary") return req.prompt;
  const tag = (name: string) => `${name}-${nonce}`;
  const parts: string[] = [];
  const context = runContextBlock(req.context, nonce);
  if (context) parts.push(context);
  if (!req.conversationId && req.instructions.trim())
    parts.push(
      [
        `<${tag("polvo-instructions")}>`,
        "These are your standing instructions from polvo, the app you work for. Follow them for the whole conversation.",
        "",
        req.instructions.trim(),
        `</${tag("polvo-instructions")}>`,
      ].join("\n"),
    );
  if (skills.length > 0)
    parts.push(
      [
        `<${tag("polvo-skills")}>`,
        "Skills you have. When one fits the task, read its SKILL.md first and follow it; its other files sit next to it.",
        ...skills.map(
          (s) => `- ${s.name}: ${s.description.replace(/\s+/g, " ").trim()} (${s.path})`,
        ),
        `</${tag("polvo-skills")}>`,
      ].join("\n"),
    );
  let message = req.prompt;
  if (req.attachments.length > 0) {
    const list = req.attachments.map((a) => `- ${a.path} (${a.mime})`).join("\n");
    message = `${message}\n\nAttached files, relative to the working directory:\n${list}`;
  }
  if (parts.length === 0) return message;
  const owner = tag("owner-message");
  return `${parts.join("\n\n")}\n\n<${owner}>\n${message}\n</${owner}>`;
}
