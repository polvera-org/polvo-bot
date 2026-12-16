import { z } from "zod";

import { folderFileContentSchema } from "./folder-files.js";

/**
 * A file delivered to a chat (#717), as the Files screen shows it
 * (`GET /api/threads/:id/attachments/:attachmentId/file`): what it is and its content as the
 * viewer reads it. Text is redacted and at most CHAT_FILE_TEXT_MAX_BYTES; a picture is `image` and
 * a PDF `pdf` (their bytes come from the attachment's own URL); anything else is `binary`.
 */
export const CHAT_FILE_TEXT_MAX_BYTES = 1024 * 1024;

export const chatFileSchema = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  name: z.string(),
  bytes: z.number().int().nonnegative(),
  mediaType: z.string(),
  origin: z.enum(["upload", "agent"]),
  createdAt: z.string(),
  content: folderFileContentSchema,
});
export type ChatFileDto = z.infer<typeof chatFileSchema>;
