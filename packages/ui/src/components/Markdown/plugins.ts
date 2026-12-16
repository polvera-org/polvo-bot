import type { Element, ElementContent, Nodes, Root as HastRoot } from "hast";
import type { Blockquote, Code, Root, RootContent } from "mdast";

/** `1.234,50`, `R$ 0,00`, `-12%`, `+3`. Needs at least one digit. */
const NUMERIC_CELL = /^(?=.*\d)[-+−]?\s?(R\$|\$|€|£)?\s?[-+−]?[\d.,]+%?(\s?\([\d.,]+\))?$/;

export function isNumericText(text: string): boolean {
  return NUMERIC_CELL.test(text.trim());
}

/**
 * `$x^2$` inline math. Money is `$5` and `R$ 10` here, so a single-dollar pair only counts as
 * math the pandoc way: no space just inside either `$`, no digit straight after the opening one
 * or after the closing one. Matches are rewritten to `$$x^2$$`, which remark-math reads as inline
 * math. Code spans and fences are left alone.
 */
const INLINE_MATH = /(?<![\w$\\])\$(?=[^\s$\d])([^$\n]*?[^\s$\\])\$(?![\d$])/g;
const CODE = /(^ {0,3}(`{3,}|~{3,})[\s\S]*?(^ {0,3}\2[ \t]*$|(?![\s\S]))|`+[^`\n]*`+)/gm;

export const HAS_INLINE_MATH = new RegExp(INLINE_MATH.source);

export function normalizeInlineMath(source: string): string {
  if (!source.includes("$")) return source;
  let out = "";
  let last = 0;
  const swap = (text: string) => text.replace(INLINE_MATH, (_m, body: string) => `$$${body}$$`);
  for (const m of source.matchAll(CODE)) {
    out += swap(source.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + swap(source.slice(last));
}

export type AlertKind = "note" | "tip" | "important" | "warning" | "caution";
const ALERT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i;

/**
 * Remark: `> [!NOTE]` blockquotes become `<blockquote data-alert="note">` with the marker
 * removed. Ordinary blockquotes are untouched.
 */
export function remarkAlerts() {
  return (tree: Root) => {
    const visit = (nodes: RootContent[]) => {
      for (const node of nodes) {
        if (node.type === "blockquote") convertAlert(node);
        if ("children" in node) visit(node.children);
      }
    };
    visit(tree.children);
  };
}

function convertAlert(quote: Blockquote): void {
  const first = quote.children[0];
  if (first?.type !== "paragraph") return;
  const text = first.children[0];
  if (text?.type !== "text") return;
  const match = ALERT_MARKER.exec(text.value);
  if (!match) return;
  text.value = text.value.slice(match[0].length);
  if (text.value === "") first.children.shift();
  if (first.children.length === 0) quote.children.shift();
  const data = (quote.data ??= {});
  data.hProperties = { ...data.hProperties, dataAlert: (match[1] ?? "").toLowerCase() };
}

const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;

/**
 * Remark: marks fenced code whose closing fence has arrived (`data-closed`), so streaming
 * output isn't treated as a finished mermaid diagram mid-flight.
 */
export function remarkFenceState() {
  return (tree: Root, file: { toString(): string }) => {
    const source = String(file);
    const visit = (nodes: RootContent[]) => {
      for (const node of nodes) {
        if (node.type === "code") markFence(node, source);
        else if ("children" in node) visit(node.children);
      }
    };
    visit(tree.children);
  };
}

function markFence(node: Code, source: string): void {
  const { start, end } = node.position ?? {};
  if (start?.offset === undefined || end?.offset === undefined) return;
  const lines = source.slice(start.offset, end.offset).split("\n");
  const closed = lines.length > 1 && FENCE_CLOSE.test(lines[lines.length - 1] ?? "");
  const data = (node.data ??= {});
  data.hProperties = { ...data.hProperties, dataClosed: closed ? "true" : "false" };
}

export function hastText(node: Nodes): string {
  if (node.type === "text") return node.value;
  if ("children" in node) return node.children.map(hastText).join("");
  return "";
}

function isElement(node: ElementContent, tag: string): node is Element {
  return node.type === "element" && node.tagName === tag;
}

function addClass(el: Element, name: string): void {
  const cls = el.properties.className;
  el.properties.className = Array.isArray(cls)
    ? [...cls, name]
    : cls
      ? [String(cls), name]
      : [name];
}

/**
 * Rehype: tag numeric table cells with `polvo-md__num` (right-aligned, tabular). A header cell
 * follows its column: numeric when every non-empty body cell in it is. Explicit GFM alignment
 * (`:---:`) wins.
 */
export function rehypeNumericCells() {
  return (tree: HastRoot) => {
    const walk = (nodes: ElementContent[]) => {
      for (const node of nodes) {
        if (node.type !== "element") continue;
        if (node.tagName === "table") tagTable(node);
        else walk(node.children);
      }
    };
    walk(tree.children as ElementContent[]);
  };
}

/**
 * remark-rehype prefixes footnote and back-link ids with `clobberPrefix` but leaves the section
 * label's id (`footnote-label`) and the references' `aria-describedby` to it fixed. Give them the
 * same prefix, so two renders on one page never share an id.
 */
export function rehypeFootnoteLabel(prefix: string) {
  return () => (tree: HastRoot) => {
    const walk = (nodes: ElementContent[]) => {
      for (const node of nodes) {
        if (node.type !== "element") continue;
        const props = node.properties;
        if (props.id === "footnote-label") props.id = `${prefix}footnote-label`;
        if (Array.isArray(props.ariaDescribedBy)) {
          props.ariaDescribedBy = props.ariaDescribedBy.map((id) =>
            id === "footnote-label" ? `${prefix}footnote-label` : id,
          );
        }
        walk(node.children);
      }
    };
    walk(tree.children as ElementContent[]);
  };
}

function rowsOf(table: Element, section: "thead" | "tbody"): Element[][] {
  return table.children
    .filter((c): c is Element => isElement(c, section))
    .flatMap((s) => s.children.filter((r): r is Element => isElement(r, "tr")))
    .map((tr) => tr.children.filter((c): c is Element => isElement(c, "td") || isElement(c, "th")));
}

function tagTable(table: Element): void {
  const body = rowsOf(table, "tbody");
  const width = Math.max(0, ...body.map((r) => r.length));
  const numericCol: boolean[] = [];
  for (let col = 0; col < width; col++) {
    const texts = body
      .map((r) => {
        const cell = r[col];
        return cell ? hastText(cell).trim() : "";
      })
      .filter((t) => t !== "");
    numericCol[col] = texts.length > 0 && texts.every(isNumericText);
  }
  for (const cell of body.flat()) {
    if (cell.properties.align) continue;
    if (isNumericText(hastText(cell))) addClass(cell, "polvo-md__num");
  }
  for (const row of rowsOf(table, "thead")) {
    row.forEach((cell, col) => {
      if (!cell.properties.align && numericCol[col]) addClass(cell, "polvo-md__num");
    });
  }
}
