import { useEffect, useId, useState, type ReactNode } from "react";

import { loadMermaid } from "./lazy.js";

export interface MermaidBlockProps {
  code: string;
  /** Shown while loading and when the diagram fails to parse. */
  fallback: ReactNode;
}

/** Theme tokens read from the live CSS, so diagrams follow light/dark and user overrides. */
const THEME_MAP: Record<string, string> = {
  background: "--polvo-bg",
  primaryColor: "--polvo-surface-2",
  primaryTextColor: "--polvo-text",
  primaryBorderColor: "--polvo-border-strong",
  secondaryColor: "--polvo-accent-subtle",
  tertiaryColor: "--polvo-surface",
  lineColor: "--polvo-text-muted",
  textColor: "--polvo-text",
  fontFamily: "--polvo-font-sans",
};

function readThemeVariables(): Record<string, string> {
  const css = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const [key, token] of Object.entries(THEME_MAP)) {
    const value = css.getPropertyValue(token).trim();
    if (value) vars[key] = value;
  }
  return vars;
}

/** Bumps whenever the page flips light/dark (forced `data-theme` or the OS preference). */
function useThemeEpoch(): number {
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const bump = () => setEpoch((n) => n + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : undefined;
    media?.addEventListener("change", bump);
    return () => {
      observer.disconnect();
      media?.removeEventListener("change", bump);
    };
  }, []);
  return epoch;
}

/**
 * Renders a closed ```mermaid fence. mermaid loads on first use; `securityLevel: "strict"` and
 * no HTML labels, so the SVG it returns is sanitized. Any parse error keeps the code visible.
 */
export function MermaidBlock({ code, fallback }: MermaidBlockProps) {
  const id = `polvo-mmd-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const epoch = useThemeEpoch();
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          htmlLabels: false,
          flowchart: { htmlLabels: false },
          theme: "base",
          themeVariables: readThemeVariables(),
        });
        const result = await mermaid.render(id, code);
        if (!live) return;
        setSvg(result.svg);
        setFailed(false);
      } catch {
        // mermaid leaves its error graphic behind in <body>
        document.getElementById(`d${id}`)?.remove();
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [code, id, epoch]);

  if (failed || svg === null) return <>{fallback}</>;
  return (
    <div
      className="polvo-md__mermaid polvo-scroll"
      role="img"
      aria-label="Diagram"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
