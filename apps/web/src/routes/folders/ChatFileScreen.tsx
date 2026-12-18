import { DownloadSimpleIcon } from "@phosphor-icons/react/dist/csr/DownloadSimple";
import { FileXIcon } from "@phosphor-icons/react/dist/csr/FileX";
import { Button, Icon } from "@polvo/ui";
import { Link, useLocation } from "react-router";

import { chatFileContentUrl, useChatFile } from "../../api/chatFiles";
import { ApiError } from "../../api/client";
import { useRawFrame } from "../../api/rawFrame";
import { useRawImage } from "../../api/rawImage";
import { useThread } from "../../api/threads";
import { PageScaffold } from "../../components/PageScaffold";
import { formatStamp } from "../../lib/dates";
import { parseChatFileUrl } from "./chatFileUrls";
import { fileIconOf } from "./fileKind";
import { FileHeader, Framed } from "./FileScreen";
import {
  FileViewer,
  ImageFrame,
  ViewerNotice,
  ViewerSkeleton,
  type FramePreview,
} from "./FileViewer";

/**
 * Route `/folders/chat/:threadId/:attachmentId`: a file an agent sent to a chat (#717), read only,
 * with the same viewer as every file in Folders. The crumbs lead back to the chat; Download saves
 * the file as it was sent.
 */
export function ChatFileScreen() {
  const ref = parseChatFileUrl(useLocation().pathname);
  if (!ref) {
    return (
      <PageScaffold title="File" back="/" backOn="phone" width="full" padded={false}>
        <div className="file-screen">
          <ViewerNotice
            icon={FileXIcon}
            title="This isn't a file polvo can open."
            action={
              <Link className="polvo-link" to="/">
                Back to Workspace
              </Link>
            }
          />
        </div>
      </PageScaffold>
    );
  }
  return (
    <ChatFile
      key={`${ref.threadId}:${ref.attachmentId}`}
      threadId={ref.threadId}
      id={ref.attachmentId}
    />
  );
}

function ChatImage(p: { url: string; path: string; bytes: number; mime: string }) {
  const img = useRawImage(p.url);
  return <ImageFrame {...img} path={p.path} bytes={p.bytes} mime={p.mime} />;
}

/** An .html page (sandboxed) or a PDF of the chat, framed from its content URL. */
function ChatFrame({ url, frame }: { url: string; frame: FramePreview }) {
  return <Framed frame={frame} src={useRawFrame(url)} />;
}

function DownloadButton({ threadId, id, name }: { threadId: string; id: string; name: string }) {
  const url = chatFileContentUrl(threadId, id, { download: true });
  const href = useRawImage(url).src ?? url;
  return (
    <a
      className="polvo-button polvo-button--secondary polvo-button--sm"
      href={href}
      download={name}
    >
      <span className="polvo-button__icon" aria-hidden="true">
        <Icon icon={DownloadSimpleIcon} size={16} />
      </span>
      Download
    </a>
  );
}

function ChatFile({ threadId, id }: { threadId: string; id: string }) {
  const read = useChatFile(threadId, id);
  const chat = useThread(threadId).data;
  const back = `/chat/${threadId}`;
  const file = read.data;
  const name = file?.name ?? "File";
  const chatLabel = chat?.title || "Chat";
  return (
    <PageScaffold
      title={name}
      back={back}
      width="full"
      padded={false}
      media={<Icon icon={fileIconOf(name)} size={20} />}
      actions={file ? <DownloadButton threadId={threadId} id={id} name={file.name} /> : undefined}
    >
      <div className="file-screen">
        {read.isPending ? (
          <ViewerSkeleton />
        ) : read.error || !file ? (
          <ViewerNotice
            icon={FileXIcon}
            title={
              read.error instanceof ApiError && read.error.status === 404
                ? "This file is not in this chat any more."
                : "polvo couldn't open this file."
            }
            action={
              read.error instanceof ApiError && read.error.status === 404 ? (
                <Link className="polvo-link" to={back}>
                  Back to the chat
                </Link>
              ) : (
                <Button size="sm" onClick={() => void read.refetch()}>
                  Try again
                </Button>
              )
            }
          />
        ) : (
          <>
            <FileHeader
              crumbs={[
                { label: chatLabel, to: back, truncate: true },
                { label: file.name, truncate: true },
              ]}
              meta={
                <>
                  <span className="file-head__source">Sent in the chat</span>
                  <span>{formatStamp(file.createdAt)}</span>
                </>
              }
            />
            <FileViewer
              path={file.name}
              bytes={file.bytes}
              content={file.content}
              renderImage={(i) => <ChatImage url={chatFileContentUrl(threadId, id)} {...i} />}
              renderFrame={(f) => <ChatFrame url={chatFileContentUrl(threadId, id)} frame={f} />}
            />
          </>
        )}
      </div>
    </PageScaffold>
  );
}
