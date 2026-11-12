/**
 * Work on screen that a reload would lose: a message being written, pictures attached or still
 * uploading. Whoever has such work holds the guard while it lasts; the update check (lib/update.ts)
 * reloads by itself only while nobody holds it.
 */
const holds = new Set<symbol>();

/** Hold the guard; call the returned function to let go. Letting go twice is harmless. */
export function holdReload(): () => void {
  const token = Symbol("reload-hold");
  holds.add(token);
  return () => {
    holds.delete(token);
  };
}

export const reloadHeld = (): boolean => holds.size > 0;
