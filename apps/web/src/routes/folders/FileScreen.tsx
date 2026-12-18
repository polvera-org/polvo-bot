import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { FileXIcon } from "@phosphor-icons/react/dist/csr/FileX";
import { FolderSimpleDashedIcon } from "@phosphor-icons/react/dist/csr/FolderSimpleDashed";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import type { FolderFileContent, FolderRefDto, FolderSourceDto } from "@polvo/shared";
import { Banner, Button, Icon, IconButton, useToast } from "@polvo/ui";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";

import { ApiError, errorMessage, reasonOf } from "../../api/client";
import {
  useDiskFile,
  useDiskFrame,
  useDiskImage,
  useFolderSource,
  useRefreshFolder,
} from "../../api/folderDisk";
import { useFolderFile, useFolderFrame, useFolderImage } from "../../api/folders";
import { useWorkspaces } from "../../api/settings";
import { copyText } from "../../components/CopyLine";
import { PageScaffold } from "../../components/PageScaffold";
import { useFilesPanel } from "../../layout/filesPanel";
import { useLayoutStore } from "../../layout/panes/store";
import { fileIconOf } from "./fileKind";
import {
  FileViewer,
  ImageFrame,
  ViewerNotice,
  ViewerSkeleton,
  type FileViewerProps,
  type FramePreview,
} from "./FileViewer";
import { GitMark, statusWords } from "./GitMark";
import { HtmlFrame, PdfFrame } from "./PreviewFrame";
import { fileTabId } from "./urls";

const shortSha = (sha: string) => sha.slice(0, 7);

/* ---- header ---- */

/**
 * Where the file is: crumbs (the first may link), then a line for its source. The last crumb is
 * the file. Shared by the folder file screen and the space's own.
 */
export function FileHeader({
  crumbs,
  meta,
  stale,
}: {
  crumbs: readonly { label: string; to?: string; onClick?: () => void; truncate?: boolean }[];
  meta?: ReactNode;
  stale?: string | null;
}) {
  return (
    <header className="file-head">
      <nav aria-label="Path">
        <ol className="file-head__crumbs">
          {crumbs.map((c, i) => (
            <li
              key={`${i}:${c.label}`}
              className={
                c.truncate ? "file-head__crumb file-head__crumb--clip" : "file-head__crumb"
              }
              title={c.truncate ? c.label : undefined}
              aria-current={i === crumbs.length - 1 ? "page" : undefined}
            >
              {c.to ? (
                <Link className="polvo-link" to={c.to}>
                  {c.label}
                </Link>
              ) : c.onClick ? (
                <button
                  type="button"
                  className="polvo-link file-head__crumb-btn"
                  onClick={c.onClick}
                >
                  {c.label}
                </button>
              ) : (
                c.label
              )}
            </li>
          ))}
        </ol>
      </nav>
      {meta ? <div className="file-head__meta">{meta}</div> : null}
      {stale ? <p className="file-head__stale">Showing polvo's last copy: {stale}</p> : null}
    </header>
  );
}

/** Copy `text` (a path) to the clipboard, with a tick for a moment. */
export function CopyPathButton({ text }: { text: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <IconButton
      aria-label={copied ? "Copied" : "Copy path"}
      icon={<Icon icon={copied ? CheckIcon : CopyIcon} />}
      onClick={() =>
        void copyText(text).then((ok) => {
          if (ok) setCopied(true);
          else toast({ title: "Couldn't copy. Select the text instead." });
        })
      }
    />
  );
}

/* ---- screen ---- */

/** `/folders/:workspaceId/*` when the address names no file of a folder. */
export function NotAFolderFile() {
  return (
    <PageScaffold title="File" back="/" backOn="phone" width="wide" padded={false}>
      <ViewerNotice
        icon={FileXIcon}
        title="This isn't a file polvo can open."
        action={
          <Link className="polvo-link" to="/">
            Back to Workspace
          </Link>
        }
      />
    </PageScaffold>
  );
}

/**
 * One file of one folder, read only, by folder id and path: what the route renders, and what a pane
 * host renders for a folder file. Keyed so a new file starts afresh.
 */
export function FilePane({ workspaceId, path }: { workspaceId: string; path: string }) {
  return <FolderFile key={`${workspaceId}:${path}`} id={workspaceId} path={path} />;
}

function FolderFile({ id, path }: { id: string; path: string }) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const source = useFolderSource(id);
  const { toast } = useToast();
  const folder = useWorkspaces().data?.find((w) => w.id === id);
  const refreshDisk = useRefreshFolder(id, () =>
    toast({ title: `Couldn't refresh ${folder?.name ?? "the folder"}`, variant: "danger" }),
  );
  const refresh = () => refreshDisk.mutate();

  return (
    <PageScaffold
      title={name}
      back="/"
      backOn="phone"
      width="full"
      padded={false}
      media={<Icon icon={fileIconOf(path)} size={20} />}
      actions={
        <>
          <IconButton
            aria-label="Refresh"
            icon={<Icon icon={ArrowClockwiseIcon} />}
            loading={refreshDisk.isPending}
            onClick={refresh}
          />
          <CopyPathButton text={path} />
        </>
      }
    >
      <div className="file-screen">
        <FileBody id={id} path={path} source={source} />
      </div>
    </PageScaffold>
  );
}

function FileBody({
  id,
  path,
  source,
}: {
  id: string;
  path: string;
  source: ReturnType<typeof useFolderSource>;
}) {
  const workspaces = useWorkspaces();
  const files = useFilesPanel();
  const folder = workspaces.data?.find((w) => w.id === id);
  if (source.isPending) return <ViewerSkeleton />;
  if (source.isError) {
    if (source.error instanceof ApiError && source.error.status === 404) return <FolderGone />;
    return <LoadFailed err={source.error} onRetry={() => void source.refetch()} />;
  }
  const crumbs = (last: string[]) => [
    // Opens Files on this folder and keeps the file open: no navigation.
    {
      label: folder?.name ?? "Folder",
      onClick: () => files?.open({ revealWorkspaceId: id }),
    },
    ...last.map((label) => ({ label })),
  ];
  const parts = path.split("/");
  return source.data.source === "disk" ? (
    <DiskFile
      id={id}
      path={path}
      crumbs={crumbs(parts)}
      source={source.data}
      branch={source.data.git?.branch ?? folder?.defaultBranch ?? null}
    />
  ) : (
    <CopyFile
      id={id}
      path={path}
      crumbs={crumbs(parts)}
      reason={source.data.reason}
      branch={folder?.defaultBranch ?? null}
    />
  );
}

type Crumbs = { label: string; to?: string; onClick?: () => void }[];

/** The folder is gone from the list (deleted), or never was. */
function FolderGone() {
  return (
    <ViewerNotice
      icon={FolderSimpleDashedIcon}
      title="This folder isn't here any more."
      description="It was removed from this space."
      action={
        <Link className="polvo-link" to="/">
          Back to Workspace
        </Link>
      }
    />
  );
}

/** The one failure screen: the words, and a way to try again. */
function LoadFailed({ err, onRetry }: { err: unknown; onRetry: () => void }) {
  return (
    <div className="file-screen__banner">
      <Banner
        tone="danger"
        icon={<Icon icon={WarningCircleIcon} />}
        title="Couldn't open this file."
        action={
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        }
      >
        {errorMessage(err, "Something went wrong reading the folder.")}
      </Banner>
    </div>
  );
}

/** A file that is not on the branch any more: say so, offer to close its tab. */
function FileGone({ id, path, branch }: { id: string; path: string; branch: string | null }) {
  const tabs = useLayoutStore();
  const navigate = useNavigate();
  return (
    <ViewerNotice
      icon={FileXIcon}
      title={`This file isn't on ${branch ?? "this branch"} any more.`}
      description="It was moved, renamed or deleted."
      action={
        <Button
          onClick={() => {
            tabs.closeContent(fileTabId(id, path));
            void navigate("/");
          }}
        >
          Close tab
        </Button>
      }
    />
  );
}

/** A folder polvo can't read yet, in the folder's own words, with the way to fix it. */
function FolderProblem({ reason }: { reason: string }) {
  const words =
    reason === "not_git"
      ? "This folder isn't a git project, so polvo can't show its files."
      : "This folder isn't ready yet. polvo is still getting it.";
  return (
    <ViewerNotice
      icon={FolderSimpleDashedIcon}
      title={words}
      action={
        <Link className="polvo-link" to="/settings/workspaces">
          Open Folders settings
        </Link>
      }
    />
  );
}

/** The result of a file read, shown the same way whichever source made it. */
type Read<T> = {
  data: T | undefined;
  error: unknown;
  isPending: boolean;
  refetch: () => unknown;
};

function Shown({
  id,
  path,
  read,
  branch,
  viewer,
  head,
  banner,
}: {
  id: string;
  path: string;
  read: Read<{ bytes: number; content: FolderFileContent }>;
  branch: string | null;
  viewer: Pick<FileViewerProps, "renderImage" | "renderFrame">;
  head: ReactNode;
  banner?: ReactNode;
}) {
  if (read.isPending) return <ViewerSkeleton />;
  if (read.error) {
    const status = read.error instanceof ApiError ? read.error.status : 0;
    if (status === 404) return <FileGone id={id} path={path} branch={branch} />;
    const reason = reasonOf(read.error);
    if (reason === "not_git" || reason === "not_ready") return <FolderProblem reason={reason} />;
    return <LoadFailed err={read.error} onRetry={() => void read.refetch()} />;
  }
  const d = read.data;
  if (!d) return null;
  return (
    <>
      {head}
      {banner}
      <FileViewer
        path={path}
        bytes={d.bytes}
        content={d.content}
        renderImage={viewer.renderImage}
        renderFrame={viewer.renderFrame}
      />
    </>
  );
}

function DiskImage(p: { id: string; path: string; bytes: number; mime: string }) {
  const img = useDiskImage(p.id, p.path);
  return <ImageFrame {...img} path={p.path} bytes={p.bytes} mime={p.mime} />;
}

function CopyImage(p: { id: string; path: string; bytes: number; mime: string }) {
  const img = useFolderImage(p.id, p.path);
  return <ImageFrame {...img} path={p.path} bytes={p.bytes} mime={p.mime} />;
}

/** A page or PDF framed from where `src` serves it. */
export function Framed({
  frame,
  src,
}: {
  frame: FramePreview;
  src: { src: string | null; failed: boolean };
}) {
  const name = frame.path.slice(frame.path.lastIndexOf("/") + 1);
  return frame.kind === "html" ? (
    <HtmlFrame {...src} name={name} />
  ) : (
    <PdfFrame {...src} name={name} bytes={frame.bytes} />
  );
}

function DiskFrame({ id, frame }: { id: string; frame: FramePreview }) {
  return <Framed frame={frame} src={useDiskFrame(id, frame.path)} />;
}

function CopyFrame({ id, frame }: { id: string; frame: FramePreview }) {
  return <Framed frame={frame} src={useFolderFrame(id, frame.path)} />;
}

function DiskFile({
  id,
  path,
  crumbs,
  source,
  branch,
}: {
  id: string;
  path: string;
  crumbs: Crumbs;
  source: FolderSourceDto;
  branch: string | null;
}) {
  const read = useDiskFile(id, path);
  // the folder moved off disk after the source was read: show polvo's copy instead
  if (reasonOf(read.error) === "not_on_disk") {
    return <CopyFile id={id} path={path} crumbs={crumbs} reason={source.reason} branch={branch} />;
  }
  const d = read.data;
  return (
    <Shown
      id={id}
      path={path}
      read={read}
      branch={branch}
      viewer={{
        renderImage: (i) => <DiskImage id={id} {...i} />,
        renderFrame: (f) => <DiskFrame id={id} frame={f} />,
      }}
      head={
        <FileHeader
          crumbs={crumbs}
          meta={
            <>
              <span className="file-head__source">On disk</span>
              {d?.status ? (
                <span>
                  <GitMark status={d.status} /> {statusWords(d.status)}
                </span>
              ) : null}
            </>
          }
        />
      }
      banner={
        d?.fromHead ? (
          <div className="file-screen__banner">
            <Banner tone="warning" title="Deleted on disk. This is the last committed version." />
          </div>
        ) : null
      }
    />
  );
}

function CopyFile({
  id,
  path,
  crumbs,
  reason,
  branch,
}: {
  id: string;
  path: string;
  crumbs: Crumbs;
  reason: string | null;
  branch: string | null;
}) {
  const read = useFolderFile(id, path);
  const ref: FolderRefDto | undefined = read.data?.ref;
  return (
    <Shown
      id={id}
      path={path}
      read={read}
      branch={ref?.branch ?? branch}
      viewer={{
        renderImage: (i) => <CopyImage id={id} {...i} />,
        renderFrame: (f) => <CopyFrame id={id} frame={f} />,
      }}
      head={
        <FileHeader
          crumbs={crumbs}
          stale={ref?.stale ?? null}
          meta={
            <>
              <span className="file-head__source">polvo's copy</span>
              {ref ? (
                <>
                  <span>{ref.branch}</span>
                  <code>{shortSha(ref.sha)}</code>
                </>
              ) : null}
              {reason ? <span>{reason}</span> : null}
            </>
          }
        />
      }
    />
  );
}
