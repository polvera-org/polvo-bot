import type { Options } from "react-markdown";

type PluggableList = NonNullable<Options["remarkPlugins"]>;

/**
 * Heavy features behind dynamic imports: bundlers emit separate chunks, fetched only when a
 * message needs them (`$$` math, an emoji shortcode, a labelled code fence, a mermaid diagram).
 * Tests mock this module.
 */

/** Extra unified plugins a lazy feature contributes. */
export interface LazyPlugins {
  remark?: PluggableList;
  rehype?: PluggableList;
}

export async function loadMath(): Promise<LazyPlugins> {
  const [{ default: remarkMath }, { default: rehypeKatex }] = await Promise.all([
    import("remark-math"),
    import("rehype-katex"),
    import("katex/dist/katex.min.css"),
  ]);
  return {
    // `$5` and `R$ 10` are money in this app: only `$$...$$` counts as math.
    remark: [[remarkMath, { singleDollarTextMath: false }]],
    rehype: [[rehypeKatex, { trust: false, strict: "ignore", throwOnError: false }]],
  };
}

export async function loadEmoji(): Promise<LazyPlugins> {
  const { default: remarkEmoji } = await import("remark-emoji");
  return { remark: [remarkEmoji] };
}

export async function loadHighlight(): Promise<LazyPlugins> {
  const { default: rehypeHighlight } = await import("rehype-highlight");
  // unlabeled fences stay plain: guessing a language is slow and often wrong
  return { rehype: [[rehypeHighlight, { detect: false, ignoreMissing: true }]] };
}

export interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  render(id: string, code: string): Promise<{ svg: string }>;
}

export async function loadMermaid(): Promise<MermaidApi> {
  const { default: mermaid } = await import("mermaid");
  return mermaid;
}
