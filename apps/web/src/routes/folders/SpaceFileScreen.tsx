import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { FileXIcon } from "@phosphor-icons/react/dist/csr/FileX";
import { FolderSimpleDashedIcon } from "@phosphor-icons/react/dist/csr/FolderSimpleDashed";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import { Banner, Button, Icon, IconButton } from "@polvo/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router";

import { ApiError, errorMessage } from "../../api/client";
import { spaceKey } from "../../api/queryClient";
import { useSpaceFile, useSpaceRoots } from "../../api/spaceFiles";
import { PageScaffold } from "../../components/PageScaffold";
import { useIsPhone } from "../../lib/viewport";
import { useActiveSpaceId } from "../../state/activeSpace";
import { useActiveSpace } from "../../state/useActiveSpace";
import { fileIconOf } from "./fileKind";
import { CopyPathButton, FileHeader } from "./FileScreen";
import { FileViewer, ViewerNotice, ViewerSkeleton } from "./FileViewer";
import { parseSpaceFileUrl } from "./spaceUrls";

const backToFolders = (
  <Link className="polvo-link" to="/folders">
    Back to Folders
  </Link>
);

/**
 * Route `/folders/space/*`: one file of the space's own polvo files (shared knowledge or an
 * agent's memory), read only. The handle in the URL is never shown: the header says the root's
 * name.
 */
export function SpaceFileScreen() {
  const { pathname } = useLocation();
  const path = parseSpaceFileUrl(pathname);
  if (!path) {
    return (
      <PageScaffold title="File" back="/folders" width="full" padded={false}>
        <div className="file-screen">
          <ViewerNotice
            icon={FileXIcon}
            title="This isn't a file polvo can open."
            action={backToFolders}
          />
        </div>
      </PageScaffold>
    );
  }
  return <SpaceFile key={path} path={path} />;
}

function SpaceFile({ path }: { path: string }) {
  // Up: on a phone the space's folder list (no sidebar beside the file); wide, the sidebar's root.
  const phone = useIsPhone();
  const handle = path.split("/")[0] ?? "";
  // the folder-relative path: what Copy path puts on the clipboard, never the handle
  const rest = path.slice(handle.length + 1);
  const parts = rest.split("/");
  const name = parts[parts.length - 1] ?? rest;
  const read = useSpaceFile(path);
  const roots = useSpaceRoots();
  const qc = useQueryClient();
  const spaceId = useActiveSpaceId();
  const spaceName = useActiveSpace().space?.name || "This space";
  const refresh = () =>
    void qc.invalidateQueries({ queryKey: spaceKey(spaceId, "spaceFiles") });

  const label = read.data?.root.label ?? roots.data?.roots.find((r) => r.handle === handle)?.label;

  let body;
  if (read.isPending) body = <ViewerSkeleton />;
  else if (read.isError) {
    const gone = read.error instanceof ApiError && read.error.status === 404;
    const knownRoot = roots.data?.roots.some((r) => r.handle === handle) ?? false;
    if (gone && !knownRoot) {
      body = (
        <ViewerNotice
          icon={FolderSimpleDashedIcon}
          title="This folder isn't here any more."
          description="It was removed from this space."
          action={backToFolders}
        />
      );
    } else if (gone) {
      body = (
        <ViewerNotice
          icon={FileXIcon}
          title="This file isn't here any more."
          description="It was moved, renamed or deleted."
          action={backToFolders}
        />
      );
    } else {
      body = (
        <div className="file-screen__banner">
          <Banner
            tone="danger"
            icon={<Icon icon={WarningCircleIcon} />}
            title="Couldn't open this file."
            action={
              <Button size="sm" onClick={() => void read.refetch()}>
                Try again
              </Button>
            }
          >
            {errorMessage(read.error, "Something went wrong reading this file.")}
          </Banner>
        </div>
      );
    }
  } else {
    body = (
      <>
        <FileHeader
          crumbs={[
            { label: spaceName, truncate: true },
            { label: read.data.root.label },
            ...parts.map((p) => ({ label: p })),
          ]}
          meta={<span>Read only</span>}
        />
        <FileViewer path={rest} bytes={read.data.bytes} content={read.data.content} />
      </>
    );
  }

  return (
    <PageScaffold
      title={name}
      documentTitle={label ? `${name} · ${label}` : name}
      back={phone ? "/folders/space" : "/folders"}
      width="full"
      padded={false}
      media={<Icon icon={fileIconOf(name)} size={20} />}
      actions={
        <>
          <IconButton aria-label="Refresh" icon={<Icon icon={ArrowClockwiseIcon} />} onClick={refresh} />
          <CopyPathButton text={rest} />
        </>
      }
    >
      <div className="file-screen">{body}</div>
    </PageScaffold>
  );
}
