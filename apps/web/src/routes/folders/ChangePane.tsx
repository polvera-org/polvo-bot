import { FileXIcon } from "@phosphor-icons/react/dist/csr/FileX";
import { LockSimpleIcon } from "@phosphor-icons/react/dist/csr/LockSimple";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import type { DiffFile } from "@polvo/shared";
import { Banner, Button, Diff, DiffCounts, Icon } from "@polvo/ui";
import { useMemo } from "react";
import { Link } from "react-router";

import { ApiError, errorMessage } from "../../api/client";
import { useSessionDiff } from "../../api/chat";
import { useWorkspaces } from "../../api/settings";
import { useThreadTranscript } from "../../api/threads";
import { PageScaffold } from "../../components/PageScaffold";
import { fileVerb } from "../chat/words";
import { DEFAULT_FOLDER } from "./changeUrls";
import { fileIconOf } from "./fileKind";
import { FileHeader } from "./FileScreen";
import { ViewerNotice, ViewerSkeleton } from "./FileViewer";
import { patchHunks } from "./patchHunks";

/**
 * A chat's change to one file (multiplexing blueprint step 13): the session diff of `path` in
 * `folder` (a workspace id, or `-` for the chat's default folder), read from the chat's current
 * session, the diff the Changes sheet shows. Read only. A private file shows no patch: the server
 * sends none for it, and the pane never draws one.
 */
export function ChangePane({
  threadId,
  folder,
  path,
}: {
  threadId: string;
  folder: string;
  path: string;
}) {
  return <Change key={`${threadId}:${folder}:${path}`} threadId={threadId} folder={folder} path={path} />;
}

function Change({ threadId, folder, path }: { threadId: string; folder: string; path: string }) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const workspaces = useWorkspaces().data;
  const folderName =
    folder === DEFAULT_FOLDER ? null : (workspaces?.find((w) => w.id === folder)?.name ?? null);
  return (
    <PageScaffold
      title={name}
      back={`/chat/${encodeURIComponent(threadId)}`}
      width="full"
      padded={false}
      media={<Icon icon={fileIconOf(path)} size={20} />}
    >
      <div className="file-screen">
        <ChangeBody threadId={threadId} folder={folder} path={path} folderName={folderName} />
      </div>
    </PageScaffold>
  );
}

function ChangeBody({
  threadId,
  folder,
  path,
  folderName,
}: {
  threadId: string;
  folder: string;
  path: string;
  folderName: string | null;
}) {
  const transcript = useThreadTranscript(threadId);
  const session = transcript.data?.session ?? null;
  // Read only while the chat has something uncommitted: a clean folder has no diff to show.
  const waiting = session?.changes === "uncommitted";
  const diff = useSessionDiff(session?.id ?? "", waiting, folder === DEFAULT_FOLDER ? undefined : folder);
  const retry = () => void (transcript.isError ? transcript.refetch() : diff.refetch());

  if (transcript.isPending) return <ViewerSkeleton />;
  if (transcript.isError || (waiting && diff.isError && !isNotFound(diff.error))) {
    return (
      <div className="file-screen__banner">
        <Banner
          tone="danger"
          icon={<Icon icon={WarningCircleIcon} />}
          title="Couldn't load the changes."
          action={
            <Button size="sm" onClick={retry}>
              Try again
            </Button>
          }
        >
          {errorMessage(
            transcript.isError ? transcript.error : diff.error,
            "Something went wrong reading the chat.",
          )}
        </Banner>
      </div>
    );
  }
  if (waiting && diff.isPending) return <ViewerSkeleton />;
  const file = waiting ? diff.data?.files.find((f) => f.path === path) : undefined;
  if (!file) {
    return (
      <ViewerNotice
        icon={FileXIcon}
        title="No change to this file is waiting."
        description="It was kept, discarded or sent for review, or this chat never changed it."
        action={
          <Link className="polvo-link" to={`/chat/${encodeURIComponent(threadId)}`}>
            Back to the chat
          </Link>
        }
      />
    );
  }
  return <Shown file={file} folderName={folderName} />;
}

const isNotFound = (err: unknown) => err instanceof ApiError && err.status === 404;

function Shown({ file, folderName }: { file: DiffFile; folderName: string | null }) {
  const hunks = useMemo(() => (file.hidden ? [] : patchHunks(file.patch)), [file]);
  const crumbs = [...(folderName ? [{ label: folderName }] : []), ...file.path.split("/").map((label) => ({ label }))];
  return (
    <>
      <FileHeader
        crumbs={crumbs}
        meta={
          <>
            <span className="file-head__source">{fileVerb(file.status)}</span>
            {file.hidden ? null : <DiffCounts added={file.additions} removed={file.deletions} />}
          </>
        }
      />
      {file.hidden ? (
        <ViewerNotice
          icon={LockSimpleIcon}
          title="A private file."
          description="What is in it is not shown, and it is never kept."
        />
      ) : hunks.length === 0 ? (
        <ViewerNotice icon={FileXIcon} title="Its lines are not shown." description="It is not a text file, or too large to show here." />
      ) : (
        <Diff path={file.path} hunks={hunks} showNumbers highlight hideHeader />
      )}
    </>
  );
}
