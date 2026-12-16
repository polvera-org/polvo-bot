import { useRawSource } from "./rawImage";

/**
 * The `src` of a page or PDF served at `url` for a preview `<iframe>`, the twin of `useRawImage`:
 * the URL itself on the API, whose headers isolate it (`sandbox allow-scripts` for a page); an
 * object URL on the mock, which has no server (the frame's own `sandbox` isolates a page there).
 */
export function useRawFrame(url: string): { src: string | null; failed: boolean } {
  return useRawSource(url);
}
