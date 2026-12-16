import { DownloadSimpleIcon } from "@phosphor-icons/react/dist/csr/DownloadSimple";
import { PaperclipIcon } from "@phosphor-icons/react/dist/csr/Paperclip";
import type { Card } from "@polvo/shared";
import { Icon } from "@polvo/ui";
import { Link } from "react-router";

import { chatFileContentUrl } from "../../api/chatFiles";
import { useRawImage } from "../../api/rawImage";
import { ChatCard } from "../../components/ChatCard";
import { chatFileUrl } from "../folders/chatFileUrls";
import { fileIconOf } from "../folders/fileKind";
import { formatBytes } from "../folders/FileViewer";
import { useChatEnv } from "./env";

type FilesCardData = Extract<Card, { kind: "files" }>;
/** What a row shows of a chat file: an agent's delivery (#717) or the owner's upload (#718). */
export type ChatFile = Pick<
  FilesCardData["files"][number],
  "id" | "name" | "mediaType" | "sizeBytes"
>;

/** A type in words: what the row says after the size. */
function kindWords(f: ChatFile): string {
  if (f.mediaType.startsWith("image/")) return "Picture";
  if (f.mediaType === "application/pdf") return "PDF";
  if (f.mediaType === "text/html") return "Web page";
  if (f.mediaType === "text/plain") return "Text";
  const dot = f.name.lastIndexOf(".");
  return dot > 0 ? `${f.name.slice(dot + 1).toUpperCase()} file` : "File";
}

/**
 * The download icon: a plain link to the file's bytes with `download`, so the browser saves it
 * and the chat stays where it is. On the mock the bytes come through the page (an object URL).
 */
function DownloadLink({ threadId, file }: { threadId: string; file: ChatFile }) {
  const url = chatFileContentUrl(threadId, file.id, { download: true });
  const href = useRawImage(url).src ?? url;
  const label = `Download ${file.name}`;
  return (
    <a
      className="polvo-button polvo-button--ghost polvo-icon-button polvo-icon-button--md chat-attachments__download"
      href={href}
      download={file.name}
      aria-label={label}
      title={label}
    >
      <span className="polvo-button__icon" aria-hidden="true">
        <Icon icon={DownloadSimpleIcon} size={18} />
      </span>
    </a>
  );
}

/**
 * Files an agent sent to this chat (`send_files`, #717): one row per file. The row opens the file
 * in Folders; its icon downloads it without leaving the chat.
 */
export function FilesCard({ card }: { card: FilesCardData }) {
  const { threadId } = useChatEnv();
  const n = card.files.length;
  return (
    <ChatCard
      icon={<Icon icon={PaperclipIcon} size={16} />}
      title={n === 1 ? "Sent a file" : `Sent ${n} files`}
      testId="files-card"
    >
      <ChatFileRows threadId={threadId} files={card.files} />
    </ChatCard>
  );
}

/** Chat files, one row each: the row opens the file in Folders, its icon downloads it. */
export function ChatFileRows({
  threadId,
  files,
  label,
}: {
  threadId: string;
  files: readonly ChatFile[];
  label?: string;
}) {
  return (
    <ul className="chat-attachments" role="list" {...(label ? { "aria-label": label } : {})}>
      {files.map((f) => (
        <li key={f.id} className="chat-attachments__row">
          <Link className="chat-attachments__open" to={chatFileUrl(threadId, f.id)}>
            <span className="chat-attachments__icon" aria-hidden="true">
              <Icon icon={fileIconOf(f.name)} size={20} />
            </span>
            <span className="chat-attachments__text">
              <span className="chat-attachments__name">{f.name}</span>
              <span className="chat-attachments__meta">
                {kindWords(f)} · {formatBytes(f.sizeBytes)}
              </span>
            </span>
          </Link>
          <DownloadLink threadId={threadId} file={f} />
        </li>
      ))}
    </ul>
  );
}
