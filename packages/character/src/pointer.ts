/*
 * The pointer, as something a character attends to. One shared listener on the window, however many characters follow (a character
 * notices a cursor that is near it, not only one over it), at most one animation frame for all of them, and the point given in the drawing's own 100 x 100 space, so a style decides what near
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

interface Follower {
  move(x: number, y: number): void;
  send(): void;
  drop(): void;
  doc: HTMLElement;
}

/* One set of window listeners and one frame for every follower: a grid of characters costs the
   same listeners as one. */
const followers = new Set<Follower>();
let hubFrame = 0;
let hubOn = false;

const flush = () => {
  hubFrame = 0;
  for (const f of [...followers]) f.send();
};
const hubQueue = () => {
  if (!hubFrame) hubFrame = requestAnimationFrame(flush);
};
const hubMove = (event: PointerEvent) => {
  if (event.pointerType === "touch") return;
  for (const f of followers) f.move(event.clientX, event.clientY);
  hubQueue();
};
const hubBlur = () => {
  for (const f of [...followers]) f.drop();
};
const hubLeave = () => hubBlur();

function join(f: Follower): void {
  followers.add(f);
  if (hubOn) return;
  hubOn = true;
  window.addEventListener("pointermove", hubMove, { passive: true });
  window.addEventListener("scroll", hubQueue, { passive: true });
  window.addEventListener("blur", hubBlur);
  f.doc.addEventListener("pointerleave", hubLeave);
}

function leave(f: Follower): void {
  followers.delete(f);
  f.doc.removeEventListener("pointerleave", hubLeave);
  if (followers.size) {
    // the document the hub listens on may have been this follower's: move it to another
    const next = followers.values().next().value as Follower;
    next.doc.addEventListener("pointerleave", hubLeave);
    return;
  }
  hubOn = false;
  window.removeEventListener("pointermove", hubMove);
  window.removeEventListener("scroll", hubQueue);
  window.removeEventListener("blur", hubBlur);
  if (hubFrame) cancelAnimationFrame(hubFrame);
  hubFrame = 0;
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
  let live = true;
  const follower: Follower = {
    doc: el.ownerDocument.documentElement,
    move(x, y) {
      pointer = { x, y };
      options.onMove?.();
    },
    send() {
      const box = el.getBoundingClientRect();
      if (!pointer || box.width === 0 || box.height === 0) return;
      attend([((pointer.x - box.left) / box.width) * 100, ((pointer.y - box.top) / box.height) * 100]);
    },
    drop() {
      if (pointer) attend(null);
      pointer = null;
    },
  };
  join(follower);

  return {
    release() {
      pointer = null;
      attend(null);
    },
    dispose() {
      if (!live) return;
      live = false;
      leave(follower);
    },
  };
}
