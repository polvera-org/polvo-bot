import type { Root } from "hast";

/** The slice of lowlight CodeView needs. Tests mock this module. */
export interface Highlighter {
  /** Highlight tree for `text`, or `undefined` when `language` has no grammar. */
  highlight(language: string, text: string): Root | undefined;
}

let cached: Promise<Highlighter> | undefined;

/** Dynamic import: bundlers emit a separate chunk, fetched on the first CodeView with a language. */
export function loadHighlighter(): Promise<Highlighter> {
  cached ??= import("lowlight").then(({ common, createLowlight }) => {
    const lowlight = createLowlight(common);
    return {
      highlight(language, text) {
        if (!lowlight.registered(language)) return undefined;
        return lowlight.highlight(language, text);
      },
    };
  });
  // a failed chunk fetch must be retryable
  cached.catch(() => {
    cached = undefined;
  });
  return cached;
}
