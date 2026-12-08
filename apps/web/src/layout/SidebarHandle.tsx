import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

import { clampWidth, SIDEBAR_MIN, widthAfterKey, type SidebarWidth } from "./sidebarWidth";

/**
 * The sidebar's right edge, which the owner drags to make it narrower or wider (tablet and
 * desktop only; the shell leaves it out on a phone). It is a focusable separator, so the keyboard
 * does the same: arrows step, Shift steps further, Home and End go to the ends. A double-click,
 * or Enter, puts the frame's width back.
 *
 * A drag does not go through React on every move: the width it is at lives in a ref, the frame
 * shows it through `onPreview` (which sets the frame's CSS variable) and the handle updates its
 * own `aria-valuenow`. The end of the drag (release, cancel, or the pointer lost) hands that last
 * width to `width.set`, which shows and keeps it. A drag the handle never finishes (it went away)
 * still tells the frame it is over, and keeps the width it moved to.
 */
export function SidebarHandle({
  width,
  onDragging,
  onPreview,
}: {
  width: SidebarWidth;
  /** The frame marks itself while a drag is on (no text selection, the resize cursor everywhere). */
  onDragging: (dragging: boolean) => void;
  /** Show this width on the frame now, without a render. */
  onPreview: (width: number) => void;
}) {
  // While a drag is on: where the sidebar starts on screen (the pointer's x minus it is the
  // width), and the width it is at. Null when no drag is on.
  const drag = useRef<{ left: number; width: number; moved: boolean } | null>(null);
  // The unmount cleanup must reach the latest callbacks, not the first render's.
  const dragging = useRef(onDragging);
  const keep = useRef(width.set);
  useEffect(() => {
    dragging.current = onDragging;
    keep.current = width.set;
  }, [onDragging, width.set]);
  useEffect(
    () => () => {
      const done = drag.current;
      if (done === null) return;
      drag.current = null;
      dragging.current(false);
      // Keep where it was dragged to, as a release would: the frame already shows that width, and
      // React must hold it too or the frame and the handle disagree once the handle is back.
      if (done.moved) keep.current(done.width);
    },
    [],
  );

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const aside = e.currentTarget.parentElement;
    drag.current = {
      left: aside ? aside.getBoundingClientRect().left : 0,
      width: width.shown,
      moved: false,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current === null) return;
    const next = clampWidth(e.clientX - drag.current.left, window.innerWidth);
    if (next === drag.current.width) return;
    drag.current.width = next;
    drag.current.moved = true;
    e.currentTarget.setAttribute("aria-valuenow", String(next));
    onPreview(next);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const done = drag.current;
    if (done === null) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    onDragging(false);
    // A press and release with no move keeps the width it had (picked, or the frame's own); a
    // drag that moved commits where it ended, even back at the frame's width, so the previewed
    // value on the frame is always one React holds too.
    if (done.moved) width.set(done.width);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The keyboard's double-click: the arrow steps from Home or End never land on the frame's
    // width again, and landing on its number would still keep it as a picked width.
    if (e.key === "Enter") {
      e.preventDefault();
      width.reset();
      return;
    }
    const next = widthAfterKey(width.shown, e.key, e.shiftKey, window.innerWidth);
    if (next === null) return;
    e.preventDefault();
    width.set(next);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the sidebar"
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={width.max}
      aria-valuenow={width.shown}
      tabIndex={0}
      title="Drag to resize. Double-click or Enter to reset."
      className="shell__resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={width.reset}
      onKeyDown={onKeyDown}
    />
  );
}
