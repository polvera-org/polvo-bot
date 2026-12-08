// @vitest-environment node
// The build's legal pages: terms.html and privacy.html are entries of the build, the build
// renders docs/legal into them (so they read without JavaScript), and every link to /terms or
// /privacy, on any page or in the form, lands on one of them.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { HtmlTagDescriptor, IndexHtmlTransformHook, Plugin } from "vite";
import { describe, expect, it } from "vitest";

import config from "../vite.config";
import { LEGAL_OUTLET, LEGAL_PAGES, legalPageOf, type LegalPageName } from "../src/legal/pages";
import { FORM, splitLinks } from "../src/waitlist/form";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const read = (path: string) => readFileSync(here(path), "utf8");
const inputs = config.build!.rollupOptions!.input as Record<string, string>;
const doc = (name: LegalPageName) => read(`../../../docs/legal/${name}.md`);

function pluginNamed(name: string): Plugin {
  const plugin = config.plugins!.flat().find((p) => p && (p as Plugin).name === name);
  if (!plugin) throw new Error(`vite.config.ts has no ${name} plugin`);
  return plugin as Plugin;
}
const legalPlugin = () => pluginNamed("polvo-www:legal");

/** Runs the plugin the way `vite build` does: resolved config, buildStart, each page, closeBundle. */
async function buildPages(names: readonly LegalPageName[]): Promise<Record<string, string>> {
  const plugin = legalPlugin();
  type Hook = (...args: unknown[]) => unknown;
  const call = (hook: unknown, ...args: unknown[]): unknown =>
    (typeof hook === "function" ? (hook as Hook) : (hook as { handler: Hook }).handler).apply({}, args);
  const resolved = { command: "build", root: here(".."), resolve: { alias: config.resolve?.alias ?? [] } };
  await call(plugin.configResolved, resolved);
  await call(plugin.buildStart, {});
  const out: Record<string, string> = {};
  try {
    for (const name of names) {
      const html = read(`../${name}.html`);
      const ctx = { filename: inputs[name], path: `/${name}.html` };
      const result = (await call(plugin.transformIndexHtml, html, ctx)) as
        | string
        | { html: string; tags: HtmlTagDescriptor[] };
      out[name] = typeof result === "string" ? result : result.html;
    }
  } finally {
    await call(plugin.closeBundle);
  }
  return out;
}

describe("legal pages in the build", () => {
  it("are entries of the build beside the landing and the waitlist", () => {
    expect(Object.keys(inputs).sort()).toEqual(["main", "privacy", "terms", "waitlist"]);
    for (const name of LEGAL_PAGES) {
      expect(inputs[name]).toBe(here(`../${name}.html`));
      const html = read(`../${name}.html`);
      expect(html).toContain(`<div id="root">${LEGAL_OUTLET}</div>`);
      expect(html).toContain(`<link rel="canonical" href="https://polvo.work/${name}" />`);
    }
  });

  it("renders each document into its page, title and all", async () => {
    const pages = await buildPages(LEGAL_PAGES);
    for (const name of LEGAL_PAGES) {
      const html = pages[name]!;
      const title = doc(name).split("\n")[0]!.replace(/^# /, "");
      expect(html).not.toContain(LEGAL_OUTLET);
      expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
      expect(html).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`));
      expect(html).toContain("Last updated: 2026-12-07");
      expect(html).toContain(`<title>${title} · polvo</title>`);
    }
  });

  it("refuses a legal page whose html has no place for the document", async () => {
    const plugin = legalPlugin();
    const hook = plugin.transformIndexHtml as { handler: IndexHtmlTransformHook };
    await expect(
      hook.handler.call({} as never, "<div id=\"root\"></div>", { filename: inputs.terms!, path: "/terms.html" }),
    ).rejects.toThrow(/terms\.html/);
  });

  it("leaves the Markdown's heavy on-demand modules out of the build, and nothing else", () => {
    const lean = pluginNamed("polvo-www:lean");
    const resolve = (id: string) => (lean.resolveId as (id: string) => string | null)(id);
    const stub = resolve("mermaid");
    expect(stub).toBeTruthy();
    for (const id of ["katex", "katex/dist/katex.min.css", "remark-math", "rehype-katex", "rehype-highlight", "remark-emoji", "leaflet", "leaflet/dist/leaflet.css"]) {
      expect(resolve(id), id).toBe(stub);
    }
    for (const id of ["react-markdown", "remark-gfm", "react", "mermaid-lite", "./katex"]) expect(resolve(id), id).toBeNull();
    const loaded = (lean.load as (id: string) => { code: string; syntheticNamedExports: boolean } | null)(stub!);
    expect(loaded).toMatchObject({ code: expect.stringMatching(/^throw /), syntheticNamedExports: true });
  });

  it("sends every link to /terms or /privacy to a built page", () => {
    const hrefs = new Set<string>();
    /* the form's own references, linked by path under the Terms checkbox */
    for (const field of FORM.fields) for (const link of splitLinks(field.label).links) hrefs.add(link.href);
    /* the pages' links, and the documents' links to each other */
    const sources = [
      "../src/page/WaitlistPage.tsx",
      "../src/page/LegalPage.tsx",
      "../src/page/Footer.tsx",
      "../src/page/parts.tsx",
      "../src/content.ts",
      "../../../docs/legal/terms.md",
      "../../../docs/legal/privacy.md",
    ];
    for (const source of sources) {
      for (const m of read(source).matchAll(/(?:https:\/\/polvo\.work|["(])(\/(?:terms|privacy)(?:\.html)?\/?)(?![\w-])/g)) {
        hrefs.add(m[1]!);
      }
    }
    expect([...hrefs].sort()).toEqual(["/privacy", "/terms"]);
    for (const href of hrefs) {
      const name = legalPageOf(href);
      expect(name, href).not.toBeNull();
      expect(existsSync(inputs[name!]!), href).toBe(true);
    }
  });
});
