/*
 * The pointer, as something a character attends to. One listener on the window (a character
 * notices a cursor that is near it, not only one over it), at most one update per animation
 * frame, and the point given in the drawing's own 100 x 100 space, so a style decides what near
 * means. A finger is not a cursor: touch moves are ignored, so on a phone nothing follows between
 * taps. `PolvoCharacter` (alive) and `AgentCharacter` in `@polvo/ui` both follow the pointer
 * through this.
 */

export type PointerPoint = readonly [number, number];

export interface PointerFollow {
  /** Let go of the pointer now: `attend(null)`, until it moves again. */
  release(): void;
  /** Stop listening. Leaves no listener or frame behind. */
  dispose(): void;
}

export interface FollowPointerOptions {
  /** Called on every pointer move that counts (not touch), before the frame that sends it. */
  onMove?(): void;
}

/**
 * Send `attend` the pointer's position relative to `el` (0..100 across its box; outside it the
 * numbers go past 0 or 100), or null when the pointer leaves the page or the window loses focus.
 */
export function followPointer(
  el: Element,
  attend: (point: PointerPoint | null) => void,
  options: FollowPointerOptions = {},
): PointerFollow {
  let pointer: { x: number; y: number } | null = null;
  let frame = 0;

  const send = () => {
    frame = 0;
    const box = el.getBoundingClientRect();
    if (!pointer || box.width === 0 || box.height === 0) return;
    attend([((pointer.x - box.left) / box.width) * 100, ((pointer.y - box.top) / box.height) * 100]);
  };
  const queue = () => {
    if (!frame && pointer) frame = requestAnimationFrame(send);
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    pointer = { x: event.clientX, y: event.clientY };
    options.onMove?.();
    queue();
  };
  const release = () => {
    pointer = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    attend(null);
  };
  const root = el.ownerDocument.documentElement;

  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("blur", release);
  root.addEventListener("pointerleave", release);

  return {
    release,
    dispose() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("scroll", queue);
      window.removeEventListener("blur", release);
      root.removeEventListener("pointerleave", release);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    },
  };
}
