import type { Element } from "hast";
import { useEffect, useId, useState, type MouseEvent } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

import { cx } from "../../internal/cx.js";
import {
  InfoIcon,
  LightbulbIcon,
  SealWarningIcon,
  WarningIcon,
  WarningOctagonIcon,
} from "../../internal/icons.js";
import { Icon, type IconGlyph } from "../Icon/index.js";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "../Table/index.js";
import { CodeBlock } from "./CodeBlock.js";
import { loadEmoji, loadHighlight, loadMath, type LazyPlugins } from "./lazy.js";
import { MermaidBlock } from "./MermaidBlock.js";
import {
  hastText,
  normalizeInlineMath,
  rehypeFootnoteLabel,
  rehypeNumericCells,
  remarkAlerts,
  remarkFenceState,
  type AlertKind,
} from "./plugins.js";

export interface MarkdownProps {
  /** Markdown source. Safe to re-render with a growing string while streaming. */
  children: string;
  className?: string;
  /** Tighter vertical rhythm, for chat bubbles and small panels. */
  compact?: boolean;
  /**
   * The heading level a `#` becomes. Inside a screen that already has its `h1` (the bar's title)
   * pass 2: `#` renders an `h2`, `##` an `h3`, and so on, and each keeps the size it would have had.
   */
  topHeading?: 1 | 2 | 3;
}

type Plugins = NonNullable<Options["remarkPlugins"]>;

/** Only http(s), mailto and in-page (#footnote) links survive; everything else renders as text. */
const SAFE_LINK = /^(https?:|mailto:|#)/i;
const SAFE_REMOTE = /^https?:/i;
const HAS_MATH = /\$\$/;
const HAS_EMOJI = /:[a-z_+-][a-z0-9_+-]*:/i;
const HAS_LANGUAGE_FENCE = /^ {0,3}(`{3,}|~{3,})\s*[\w+#.-]/m;

const remarkPlugins: Plugins = [remarkGfm, remarkAlerts, remarkFenceState];
const rehypePlugins: Plugins = [rehypeNumericCells];

const ALERTS: Record<AlertKind, { title: string; glyph: IconGlyph }> = {
  note: { title: "Note", glyph: InfoIcon },
  tip: { title: "Tip", glyph: LightbulbIcon },
  important: { title: "Important", glyph: SealWarningIcon },
  warning: { title: "Warning", glyph: WarningIcon },
  caution: { title: "Caution", glyph: WarningOctagonIcon },
};

function urlTransform(url: string): string {
  return SAFE_LINK.test(url.trim()) ? url : "";
}

function languageOf(code: Element | undefined): string | undefined {
  const classes = code?.properties.className;
  if (!Array.isArray(classes)) return undefined;
  const hit = classes.find((c) => String(c).startsWith("language-"));
  return hit ? String(hit).slice("language-".length) : undefined;
}

function isEmptyHeader(node: Element | undefined): boolean {
  return !!node && hastText(node).trim() === "";
}

function jumpTo(event: MouseEvent<HTMLAnchorElement>, href: string): void {
  // The app may route on the hash; scroll to the footnote ourselves instead of navigating.
  event.preventDefault();
  document.getElementById(href.slice(1))?.scrollIntoView({ block: "nearest" });
}

const components: Components = {
  a({ node: _node, href, children, ...rest }) {
    if (!href) return <span>{children}</span>;
    if (href.startsWith("#")) {
      return (
        <a {...rest} href={href} onClick={(e) => jumpTo(e, href)}>
          {children}
        </a>
      );
    }
    return (
      <a {...rest} href={href} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    );
  },
  // Model output must never load remote resources: show the alt text, linked when safe.
  img({ node: _node, src, alt }) {
    const label = alt || "image";
    if (typeof src === "string" && SAFE_REMOTE.test(src)) {
      return (
        <a href={src} target="_blank" rel="noopener noreferrer nofollow">
          {label}
        </a>
      );
    }
    return <span>{label}</span>;
  },
  input({ node: _node, checked, type }) {
    if (type !== "checkbox") return null;
    return (
      <span
        role="checkbox"
        aria-checked={!!checked}
        aria-disabled="true"
        className={cx("polvo-md__check", checked && "polvo-md__check--on")}
      />
    );
  },
  // Tables are the shared Table in its scroll layout: Markdown columns have no single label
  // to stack under, so the table stays a table and scrolls sideways when it is wide.
  table({ node: _node, children }) {
    return <Table layout="scroll">{children}</Table>;
  },
  // A model that writes `| | |` as the header leaves an empty band: drop it.
  thead({ node: _node, children }) {
    if (isEmptyHeader(_node)) return null;
    return <TableHead>{children}</TableHead>;
  },
  tbody({ node: _node, children, ...rest }) {
    return <TableBody {...rest}>{children}</TableBody>;
  },
  tr({ node: _node, children, ...rest }) {
    return <TableRow {...rest}>{children}</TableRow>;
  },
  // The numeric class and a column's alignment come from rehypeNumericCells; pass them on.
  th({ node: _node, children, ...rest }) {
    return <TableHeaderCell {...rest}>{children}</TableHeaderCell>;
  },
  td({ node: _node, children, ...rest }) {
    return <TableCell {...rest}>{children}</TableCell>;
  },
  blockquote({ node: _node, children, ...rest }) {
    const kind = (rest as { "data-alert"?: string })["data-alert"] as AlertKind | undefined;
    const alert = kind ? ALERTS[kind] : undefined;
    if (!kind || !alert) return <blockquote {...rest}>{children}</blockquote>;
    return (
      <div role="note" className={cx("polvo-md__alert", `polvo-md__alert--${kind}`)}>
        <p className="polvo-md__alert-title">
          <Icon icon={alert.glyph} size={16} />
          {alert.title}
        </p>
        {children}
      </div>
    );
  },
  pre({ node, children }) {
    const code = node?.children.find(
      (c): c is Element => c.type === "element" && c.tagName === "code",
    );
    const language = languageOf(code);
    const text = code ? hastText(code).replace(/\n$/, "") : "";
    const block = (
      <CodeBlock language={language} text={text}>
        {children}
      </CodeBlock>
    );
    const closed = code?.properties["dataClosed"] === "true";
    if (language === "mermaid" && closed) return <MermaidBlock code={text} fallback={block} />;
    return block;
  },
};

/** `#`…`######` moved down by `offset` levels (never past `h6`), keeping their visual size. */
function shiftedHeadings(offset: number): Components {
  const out: Components = {};
  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    const Tag = `h${Math.min(level + offset, 6)}` as "h2";
    out[`h${level}`] = ({ node: _node, className, children, ...rest }) => (
      <Tag {...rest} className={cx(`polvo-md__h${level}`, className)}>
        {children}
      </Tag>
    );
  }
  return out;
}

const componentsFrom: Record<1 | 2 | 3, Components> = {
  1: components,
  2: { ...components, ...shiftedHeadings(1) },
  3: { ...components, ...shiftedHeadings(2) },
};

/** Loaded lazy features, shared by every Markdown on the page. */
const loaded = new Map<() => Promise<LazyPlugins>, LazyPlugins>();

function useLazy(needed: boolean, load: () => Promise<LazyPlugins>): LazyPlugins | undefined {
  const [plugins, setPlugins] = useState(loaded.get(load));
  useEffect(() => {
    if (!needed || plugins) return;
    let live = true;
    load()
      .then((p) => {
        loaded.set(load, p);
        if (live) setPlugins(p);
      })
      .catch(() => undefined); // the feature stays plain text
    return () => {
      live = false;
    };
  }, [needed, plugins, load]);
  return needed ? plugins : undefined;
}

/**
 * Safe GFM renderer for model and user text: tables, task lists, footnotes, strikethrough,
 * emoji shortcodes, highlighted code, GitHub-style alerts, `$$` math and mermaid diagrams.
 * No raw HTML, only http(s)/mailto links, images never load.
 */
export function Markdown({ children, className, compact = false, topHeading = 1 }: MarkdownProps) {
  const source = normalizeInlineMath(children);
  const features = [
    useLazy(HAS_MATH.test(source), loadMath),
    useLazy(HAS_EMOJI.test(children), loadEmoji),
    useLazy(HAS_LANGUAGE_FENCE.test(children), loadHighlight),
  ];
  // Footnote ids are page-wide: give each render its own prefix so two renders never share them.
  // useId may hold ":" (React 18) or other symbols; keep only characters safe in a CSS selector.
  const footnotePrefix = `fn${useId().replace(/[^A-Za-z0-9_-]/g, "")}-`;
  const remark = [...remarkPlugins, ...features.flatMap((f) => f?.remark ?? [])];
  const rehype = [
    ...rehypePlugins,
    rehypeFootnoteLabel(footnotePrefix),
    ...features.flatMap((f) => f?.rehype ?? []),
  ];
  return (
    <div className={cx("polvo-md", compact && "polvo-md--compact", className)}>
      <ReactMarkdown
        remarkPlugins={remark}
        rehypePlugins={rehype}
        remarkRehypeOptions={{ clobberPrefix: footnotePrefix }}
        urlTransform={urlTransform}
        components={componentsFrom[topHeading]}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
