// Files delivered to a chat (#717): the `send_files` host tool, registered as an engine
// extension (the pattern of ../diagnostics), and what the chat's attachment routes read.
import { writeAudit } from "@polvo/db";
import type { EngineExtension, HostTool, RunScope } from "@polvo/engine";
import type { Logger } from "pino";

import { SEND_FILES_MAX, deliverFiles, sendFilesInput, type DeliverDeps } from "./deliver.js";
import { publishFilesCard, serialize, type PublishDeps } from "./publish.js";

export { attachmentsDirOf } from "./deliver.js";

export interface AttachmentsDeps extends DeliverDeps, PublishDeps {
  log: Logger;
}

const DESCRIPTION =
  `Send files to the chat you are working in, as attachments the owner can open and download. ` +
  `Up to ${SEND_FILES_MAX} files of at most 50 MB each, from your working folder, your extra folders, ` +
  `your memory folder or the space's shared folder. A path is relative to your working folder, or ` +
  `absolute. The chat keeps a copy: later edits to a file need a new send. Secret files (keys, ` +
  `credentials, .env) are refused.`;

/** Offered to a run that has a chat and is not untrusted. */
const available = (scope: RunScope) => scope.threadId !== null && scope.untrusted !== true;

export function sendFilesTool(deps: AttachmentsDeps): HostTool {
  return {
    name: "send_files",
    description: DESCRIPTION,
    input: sendFilesInput,
    available,
    summarize: (input) => {
      const n = sendFilesInput.safeParse(input).data?.files.length ?? 0;
      return n === 1 ? "Sending a file" : `Sending ${n} files`;
    },
    async call(raw, ctx) {
      const { scope } = ctx;
      if (!available(scope))
        return { ok: false, status: "refused", message: "This run cannot send files to a chat." };
      const input = sendFilesInput.parse(raw);
      // One call of a run at a time: a repeated or parallel send of the same files finds the rows
      // and the card the other one made.
      return serialize(scope.runId, async () => {
        const r = await deliverFiles(deps, scope, input);
        if (!r.ok) {
          deps.log.info({ spaceId: scope.space.id, runId: scope.runId }, "send_files refused");
          return { ok: false, status: "refused", message: r.message };
        }
        // The rows are committed. The card is published for every file of the call that has none
        // yet; when that fails, the same send again publishes it (never twice).
        const shown = await publishFilesCard(deps, scope, ctx.toolCallId, r.uncarded).catch(
          (err: unknown) => {
            deps.log.warn(
              { err, spaceId: scope.space.id, runId: scope.runId },
              "send_files card not published",
            );
            return false;
          },
        );
        if (!shown)
          return {
            ok: false,
            status: "error",
            message:
              "The files are saved in the chat, but their card could not be shown. Send the same files again to show it.",
          };
        await writeAudit(scope.space, {
          actor: { kind: "agent", ref: scope.agentId },
          action: "attachments.sent",
          target: scope.threadId!,
          detail: {
            runId: scope.runId,
            files: r.files.map((f) => ({ id: f.id, bytes: f.sizeBytes })),
          },
        });
        const n = r.files.length;
        return {
          ok: true,
          output: { files: r.files.map((f) => ({ id: f.id, name: f.name, bytes: f.sizeBytes })) },
          summary: n === 1 ? "Sent 1 file" : `Sent ${n} files`,
        };
      });
    },
  };
}

export function createAttachmentsExtension(deps: AttachmentsDeps): EngineExtension {
  return { name: "attachments", hostTools: [sendFilesTool(deps)] };
}
