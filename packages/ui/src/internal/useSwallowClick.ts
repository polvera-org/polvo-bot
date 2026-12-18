import { useCallback, useEffect, useRef } from "react";

/**
 * The click that follows a drag, when the pointer is let go over the item it carried: the browser
 * dispatches it right after `mouseup` in the same task, and would follow a link's `href` or click a
 * button. Swallow it only when the target is inside that carried item, clear on the next task (so a
 * later real click is never eaten) and on unmount (so it never leaks past the component).
 */
export function useSwallowClick(): (node: HTMLElement | undefined) => void {
  const active = useRef<(() => void) | null>(null);
  const clear = useCallback(() => {
    const fn = active.current;
    active.current = null;
    fn?.();
  }, []);
  useEffect(() => clear, [clear]);
  return useCallback(
    (node: HTMLElement | undefined) => {
      clear();
      if (!node) return;
      const stop = (event: Event) => {
        if (!(event.target instanceof Node) || !node.contains(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        clear();
      };
      const timer = setTimeout(clear, 0);
      active.current = () => {
        document.removeEventListener("click", stop, true);
        clearTimeout(timer);
      };
      document.addEventListener("click", stop, true);
    },
    [clear],
  );
}
