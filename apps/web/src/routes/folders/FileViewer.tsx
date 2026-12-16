import { ArrowsOutIcon } from "@phosphor-icons/react/dist/csr/ArrowsOut";
import { FileDashedIcon } from "@phosphor-icons/react/dist/csr/FileDashed";
import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import { ImageBrokenIcon } from "@phosphor-icons/react/dist/csr/ImageBroken";
import { LinkSimpleIcon } from "@phosphor-icons/react/dist/csr/LinkSimple";
import { LockSimpleIcon } from "@phosphor-icons/react/dist/csr/LockSimple";
import { isHtmlPreviewPath, type FolderFileContent } from "@polvo/shared";
import {
  CodeView,
  EmptyState,
  Icon,
  Markdown,
  SegmentedControl,
  Skeleton,
} from "@polvo/ui";
import { useState, type ReactNode } from "react";

import { languageOf } from "./fileKind";
import "./viewer.css";

/** "3.0 MB", "412 B". Decimal units, one decimal past a kilobyte. */
export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} KB`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  return `${(n / 1_000_000_000).toFixed(1)} GB`;
}

/** Loading: lines of different lengths where the text will be. */
export function ViewerSkeleton() {
  return (
    <div className="file-viewer__skeleton" role="status" aria-label="Loading the file">
      <Skeleton width="34%" height={22} />
      <Skeleton width="92%" />
      <Skeleton width="86%" />
      <Skeleton width="64%" />
      <Skeleton width="90%" />
      <Skeleton width="48%" />
    </div>
  );
}

/** One quiet, centred message: an icon, a sentence, what to do. Never a mascot. */
export function ViewerNotice({
  icon,
  title,
  description,
  action,
}: {
  icon: typeof FileIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="file-viewer__notice">
      <EmptyState
        icon={<Icon icon={icon} size={40} weight="regular" />}
        title={title}
        description={description}
        action={action}
      />
    </div>
  );
}

/** A picture, capped to the stage, with its type, size and dimensions under it. */
export function ImageFrame({
  src,
  failed,
  path,
  bytes,
  mime,
}: {
  src: string | null;
  failed: boolean;
  path: string;
  bytes: number;
  mime: string;
}) {
  const [dims, setDims] = useState<string | null>(null);
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (failed) {
    return <ViewerNotice icon={ImageBrokenIcon} title="polvo couldn't load this picture." />;
  }
  if (!src) return <ViewerSkeleton />;
  const type = mime.replace("image/", "").toUpperCase();
  return (
    <figure className="file-viewer__image">
      <img
        src={src}
        alt={name}
        onLoad={(e) => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
      />
      <figcaption>{[type, formatBytes(bytes), dims].filter(Boolean).join(" · ")}</figcaption>
    </figure>
  );
}

/** A framed preview: an .html page (sandboxed) or a PDF (the browser's own viewer). */
export interface FramePreview {
  kind: "html" | "pdf";
  path: string;
  bytes: number;
}

export interface FileViewerProps {
  path: string;
  bytes: number;
  content: FolderFileContent;
  /** How a picture of this source is drawn; without it a picture is a plain notice. */
  renderImage?: (image: { path: string; bytes: number; mime: string }) => ReactNode;
  /**
   * How a page or PDF of this source is framed; without it a PDF is a plain notice and an .html
   * file is its source only.
   */
  renderFrame?: (frame: FramePreview) => ReactNode;
}

/** Every kind of file the API can answer with, each in words a person reads. */
export function FileViewer({ path, bytes, content, renderImage, renderFrame }: FileViewerProps) {
  switch (content.kind) {
    case "text":
      return <TextFile path={path} text={content.text} bytes={bytes} renderFrame={renderFrame} />;
    case "image":
      return renderImage ? (
        <>{renderImage({ path, bytes, mime: content.mime })}</>
      ) : (
        <ViewerNotice icon={FileDashedIcon} title="polvo can't show this file. It isn't text." />
      );
    case "pdf":
      return renderFrame ? (
        <div className="file-viewer">
          <FrameSlot key={String(bytes)}>{renderFrame({ kind: "pdf", path, bytes })}</FrameSlot>
        </div>
      ) : (
        <ViewerNotice
          icon={FileDashedIcon}
          title="polvo can't show this PDF here."
          description={`${formatBytes(bytes)}`}
        />
      );
    case "binary":
      return (
        <ViewerNotice
          icon={FileDashedIcon}
          title="polvo can't show this file. It isn't text."
          description={`${formatBytes(bytes)}`}
        />
      );
    case "too_large":
      return (
        <ViewerNotice
          icon={ArrowsOutIcon}
          title={`This file is too large to show here (${formatBytes(bytes)}; the limit is ${formatBytes(content.limit)}).`}
        />
      );
    case "hidden":
      return (
        <ViewerNotice
          icon={LockSimpleIcon}
          title="This file may hold secrets, so polvo doesn't show it."
        />
      );
    case "link":
      return (
        <ViewerNotice
          icon={LinkSimpleIcon}
          title="This is a link to somewhere else. polvo doesn't follow links."
        />
      );
    case "submodule":
      return (
        <ViewerNotice icon={GitBranchIcon} title="This is another repository inside this one." />
      );
  }
}

function TextFile({
  path,
  text,
  bytes,
  renderFrame,
}: {
  path: string;
  text: string;
  bytes: number;
  renderFrame?: FileViewerProps["renderFrame"];
}) {
  const language = languageOf(path);
  const [view, setView] = useState<"rendered" | "source">("rendered");
  if (text === "" && bytes === 0) {
    return <ViewerNotice icon={FileIcon} title="This file is empty." />;
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (renderFrame && isHtmlPreviewPath(path)) {
    return (
      <div className="file-viewer">
        <div className="file-viewer__bar">
          <SegmentedControl
            size="sm"
            aria-label="View"
            value={view}
            onValueChange={(v) => setView(v === "source" ? "source" : "rendered")}
            options={[
              { value: "rendered", label: "Preview" },
              { value: "source", label: "Source" },
            ]}
          />
        </div>
        {view === "rendered" ? (
          // Keyed by the text, so a page that changed on a refresh loads again.
          <FrameSlot key={textKey(text)}>{renderFrame({ kind: "html", path, bytes })}</FrameSlot>
        ) : (
          <CodeView
            className="file-viewer__code"
            label={`${name}, source`}
            language={language ?? undefined}
            text={text}
          />
        )}
      </div>
    );
  }
  if (language === "markdown") {
    return (
      <div className="file-viewer">
        <div className="file-viewer__bar">
          <SegmentedControl
            size="sm"
            aria-label="View"
            value={view}
            onValueChange={(v) => setView(v === "source" ? "source" : "rendered")}
            options={[
              { value: "rendered", label: "Rendered" },
              { value: "source", label: "Source" },
            ]}
          />
        </div>
        {view === "rendered" ? (
          <article className="file-viewer__doc" aria-label={name}>
            <Markdown topHeading={2}>{text}</Markdown>
          </article>
        ) : (
          <CodeView
            className="file-viewer__code"
            label={`${name}, source`}
            language="markdown"
            text={text}
          />
        )}
      </div>
    );
  }
  return (
    <div className="file-viewer">
      <CodeView
        className="file-viewer__code"
        label={name}
        language={language ?? undefined}
        text={text}
      />
    </div>
  );
}

/** A keyed wrapper, so its frame is a new element (and loads again) when the key changes. */
function FrameSlot({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/** A short, cheap key of a text (FNV-1a and its length): equal texts, equal keys. */
function textKey(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(36)}`;
}
