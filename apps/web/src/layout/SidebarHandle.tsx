import { useRef, type KeyboardEvent, type PointerEvent } from "react";

import { SIDEBAR_MIN, widthAfterKey, type SidebarWidth } from "./sidebarWidth";

/**
 * The sidebar's right edge, which the owner drags to make it narrower or wider (tablet and
 * desktop only; the shell leaves it out on a phone). It is a focusable separator, so the keyboard
 * does the same: arrows step, Shift steps further, Home and End go to the ends. A double-click
 * puts the frame's width back. The width is kept on this device when the drag or key ends.
 */
export function SidebarHandle({
  width,
  onDragging,
}: {
  width: SidebarWidth;
  /** The frame marks itself while a drag is on (no text selection, the resize cursor everywhere). */
  onDragging: (dragging: boolean) => void;
}) {
  // Where the sidebar starts on screen, read once per drag: the pointer's x minus it is the width.
  const start = useRef<number | null>(null);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const aside = e.currentTarget.parentElement;
    start.current = aside ? aside.getBoundingClientRect().left : 0;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current === null) return;
    width.set(e.clientX - start.current, false);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current === null) return;
    start.current = null;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    onDragging(false);
    width.keep();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = widthAfterKey(width.shown, e.key, e.shiftKey, window.innerWidth);
    if (next === null) return;
    e.preventDefault();
    width.set(next, true);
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
      title="Drag to resize. Double-click to reset."
      className="shell__resize"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={width.reset}
      onKeyDown={onKeyDown}
    />
  );
}
