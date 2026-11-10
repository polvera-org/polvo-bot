import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { DeviceMobileIcon } from "@phosphor-icons/react/dist/csr/DeviceMobile";
import { MonitorIcon } from "@phosphor-icons/react/dist/csr/Monitor";
import { Button, Icon, SegmentedControl, Select, Skeleton } from "@polvo/ui";
import { useEffect, useRef, useState } from "react";

import { usePagePreview, type Page, type PageVersion } from "../../api";
import { useIsPhone } from "../../lib/viewport";

type Mode = "phone" | "desktop";

/** The width the page is laid out at, and the height shown. Scaled down to fit, never cropped. */
const FRAMES: Record<Mode, { width: number; height: number }> = {
  phone: { width: 390, height: 760 },
  desktop: { width: 1100, height: 700 },
};

/** The width of an element, kept up to date. 0 until it is measured (and where nothing measures). */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * The page itself, in a sandboxed frame at a phone's width or a desktop's. The address comes from
 * the server's preview call, is private to the owner, and is renewed before it ends, so the frame
 * only ever flickers for a moment.
 */
export function PagePreview({
  page,
  versions,
  version,
  onVersion,
}: {
  page: Page;
  versions: PageVersion[];
  version: number | null;
  onVersion: (v: number) => void;
}) {
  const phone = useIsPhone();
  const [mode, setMode] = useState<Mode>(phone ? "phone" : "desktop");
  const preview = usePagePreview(page.name, version);
  const [stage, available] = useWidth<HTMLDivElement>();

  const frame = FRAMES[mode];
  // Leave a little room around the device; on a phone the stage is as wide as the screen.
  const room = Math.max(available - 32, 0);
  const scale = room > 0 ? Math.min(1, room / frame.width) : 1;
  const url = preview.data?.previewUrl ?? null;

  return (
    <section className="pg-preview" aria-labelledby="pg-preview-title">
      <div className="pg-preview__bar">
        <h2 id="pg-preview-title" className="pg-section-title">
          Preview
        </h2>
        <div className="pg-preview__tools">
          {versions.length > 1 && version !== null ? (
            <Select
              aria-label="Version to preview"
              value={String(version)}
              onChange={(v) => onVersion(Number(v))}
              options={versions.map((v) => ({
                value: String(v.version),
                label:
                  `Version ${v.version}` +
                  (v.live ? " (live)" : v.version === page.latestVersion ? " (newest)" : ""),
              }))}
            />
          ) : null}
          <SegmentedControl
            aria-label="Preview width"
            value={mode}
            onValueChange={(v) => setMode(v as Mode)}
            options={[
              { value: "phone", label: "Phone", icon: <Icon icon={DeviceMobileIcon} /> },
              { value: "desktop", label: "Desktop", icon: <Icon icon={MonitorIcon} /> },
            ]}
          />
          <Button
            leadingIcon={<Icon icon={ArrowSquareOutIcon} />}
            disabled={url === null}
            onClick={() => {
              if (url) window.open(url, "_blank", "noopener,noreferrer");
            }}
          >
            Open in a new tab
          </Button>
        </div>
      </div>
      <div className="pg-stage" ref={stage}>
        {url ? (
          <div
            className="pg-device"
            style={{ width: frame.width * scale, height: frame.height * scale }}
          >
            <iframe
              key={mode}
              src={url}
              title={`Preview of ${page.title}, version ${version}`}
              sandbox="allow-scripts allow-forms allow-popups"
              referrerPolicy="no-referrer"
              style={{ width: frame.width, height: frame.height, transform: `scale(${scale})` }}
            />
          </div>
        ) : preview.isError ? (
          <div className="pg-stage__empty">
            <p>Couldn't open the preview.</p>
            <Button onClick={() => void preview.refetch()}>Try again</Button>
          </div>
        ) : (
          <div className="pg-stage__empty" role="status" aria-label="Opening the preview">
            <Skeleton
              shape="rect"
              width={Math.round(frame.width * scale)}
              height={Math.round(frame.height * scale * 0.6)}
            />
          </div>
        )}
      </div>
      <p className="pg-preview__note">
        This link is private to you and refreshes by itself. It is not the page's public address.
      </p>
    </section>
  );
}
