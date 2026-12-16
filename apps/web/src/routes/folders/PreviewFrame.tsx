import { FilePdfIcon } from "@phosphor-icons/react/dist/csr/FilePdf";
import { FileXIcon } from "@phosphor-icons/react/dist/csr/FileX";

import { formatBytes, ViewerNotice, ViewerSkeleton } from "./FileViewer";

/*
 * The two framed previews of Files (#716). The isolation is the server's: an HTML page is served
 * with `sandbox allow-scripts` (an opaque origin, no network) and a PDF for the browser's own
 * viewer. The frames repeat what they can, so a page stays sandboxed on the mock too, where an
 * object URL carries no headers.
 */

/**
 * An HTML page, its scripts running in a sandbox: no app origin, so no cookie, storage, parent,
 * form, popup or top navigation. `sandbox` grants `allow-scripts` and nothing more.
 */
export function HtmlFrame({
  src,
  failed,
  name,
}: {
  src: string | null;
  failed: boolean;
  name: string;
}) {
  if (failed) return <ViewerNotice icon={FileXIcon} title="polvo couldn't load this page." />;
  if (!src) return <ViewerSkeleton />;
  return (
    <iframe
      className="file-viewer__frame file-viewer__frame--page"
      src={src}
      title={`${name}, preview`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
    />
  );
}

/** Whether this browser draws a PDF inside a page (false on Android Chrome, for one). */
function pdfViewerEnabled(): boolean {
  return typeof navigator === "undefined" || navigator.pdfViewerEnabled !== false;
}

/**
 * A PDF in the browser's own viewer. Never sandboxed: viewers refuse to draw in a sandbox, and
 * the PDF's own scripts run in the viewer, not in the app. A browser with no viewer gets Open
 * and Download instead.
 */
export function PdfFrame({
  src,
  failed,
  name,
  bytes,
}: {
  src: string | null;
  failed: boolean;
  name: string;
  bytes: number;
}) {
  if (failed) return <ViewerNotice icon={FileXIcon} title="polvo couldn't load this PDF." />;
  if (!src) return <ViewerSkeleton />;
  if (!pdfViewerEnabled()) {
    return (
      <ViewerNotice
        icon={FilePdfIcon}
        title="This browser can't show a PDF inside the page."
        description={`PDF · ${formatBytes(bytes)}`}
        action={
          <span className="file-viewer__actions">
            <a className="polvo-link" href={src} target="_blank" rel="noreferrer">
              Open
            </a>
            <a className="polvo-link" href={src} download={name}>
              Download
            </a>
          </span>
        }
      />
    );
  }
  return <iframe className="file-viewer__frame file-viewer__frame--pdf" src={src} title={name} />;
}
