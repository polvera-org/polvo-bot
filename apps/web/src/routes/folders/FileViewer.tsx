import { ArrowsOutIcon } from "@phosphor-icons/react/dist/csr/ArrowsOut";
import { FileDashedIcon } from "@phosphor-icons/react/dist/csr/FileDashed";
import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import { ImageBrokenIcon } from "@phosphor-icons/react/dist/csr/ImageBroken";
import { LinkSimpleIcon } from "@phosphor-icons/react/dist/csr/LinkSimple";
import { LockSimpleIcon } from "@phosphor-icons/react/dist/csr/LockSimple";
import type { FolderFileContent } from "@polvo/shared";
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

export interface FileViewerProps {
  path: string;
  bytes: number;
  content: FolderFileContent;
  /** How a picture of this source is drawn; without it a picture is a plain notice. */
  renderImage?: (image: { path: string; bytes: number; mime: string }) => ReactNode;
}

/** Every kind of file the API can answer with, each in words a person reads. */
export function FileViewer({ path, bytes, content, renderImage }: FileViewerProps) {
  switch (content.kind) {
    case "text":
      return <TextFile path={path} text={content.text} bytes={bytes} />;
    case "image":
      return renderImage ? (
        <>{renderImage({ path, bytes, mime: content.mime })}</>
      ) : (
        <ViewerNotice icon={FileDashedIcon} title="polvo can't show this file. It isn't text." />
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

function TextFile({ path, text, bytes }: { path: string; text: string; bytes: number }) {
  const language = languageOf(path);
  const [view, setView] = useState<"rendered" | "source">("rendered");
  if (text === "" && bytes === 0) {
    return <ViewerNotice icon={FileIcon} title="This file is empty." />;
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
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
