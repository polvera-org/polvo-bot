export interface CodeViewProps {
  text: string;
  /** Highlight language; none: plain. */
  language?: string;
  /** Accessible name. */
  label: string;
  /** What Copy puts on the clipboard; default `text`. */
  copyText?: string;
  /** Past this many bytes the text is shown plain. Default 200_000. */
  highlightMaxBytes?: number;
  /** Past this many lines the text is shown plain. Default 5_000. */
  highlightMaxLines?: number;
}

/** Placeholder: plain preformatted text. Line numbers, highlighting and Copy land in their own step. */
export function CodeView({ text, label }: CodeViewProps) {
  return (
    <pre className="polvo-code-view" aria-label={label} tabIndex={0}>
      {text}
    </pre>
  );
}
