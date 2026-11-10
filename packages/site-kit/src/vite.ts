/**
 * The Vite setup every build shares. The point of it (architecture 13.1): the bundler's root is
 * the site folder in the agent's checkout, while `vite`, React and `@polvo/ui` come from the
 * kit's own install. Nothing is installed in the checkout and nothing needs the network.
 *
 * - `kitResolve`: a bare import from site source (`react`, `@polvo/ui`, `react-dom/server`) is
 *   resolved as if it were imported from inside the kit. React is always taken from the kit, so
 *   there is one copy even when `@polvo/ui` imports it.
 * - The server render is bundled whole (`ssr.noExternal: true`), so the render module runs from
 *   the checkout's cache folder without any `node_modules` next to it.
 * - The browser build uses a relative base (`./`), and the HTML is written with relative paths,
 *   so a page works under any URL prefix (the pages server's `/_v/<token>/<space>/<page>/`).
 */
import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";

import type { InlineConfig, Plugin } from "vite";

import { KIT_ANCHOR, kitRequire } from "./common.js";
import type { SiteManifest } from "./manifest.js";

export const STYLES_MODULE = "virtual:polvo-site/styles";
export const RENDER_MODULE = "virtual:polvo-site/render";
export const CLIENT_MODULE = "virtual:polvo-site/client";

const isBare = (id: string) => !/^[./\0]/.test(id) && !id.includes(":") && !/^[A-Za-z]:[\\/]/.test(id);
const inside = (root: string, file: string) => {
  const rel = relative(root, file.split("?")[0]!);
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel);
};

/** Bare imports from the site (and every React import) resolve from the kit's install. */
export function kitResolve(siteRoot: string): Plugin {
  return {
    name: "polvo-site:kit-resolve",
    enforce: "pre",
    async resolveId(id, importer, options) {
      if (!isBare(id)) return null;
      const fromSite = !importer || importer.startsWith("\0") || inside(siteRoot, importer);
      const react = /^react(?:-dom)?(?:\/|$)/.test(id);
      if (!fromSite && !react) return null;
      const resolved = await this.resolve(id, KIT_ANCHOR, { ...options, skipSelf: true });
      if (!resolved && fromSite) {
        this.error(`"${id}" is not available to sites. Pages may import react, react-dom and @polvo/ui, and files inside the site folder.`);
      }
      return resolved;
    },
  };
}

/** Modules `@polvo/ui` loads on demand that no site needs: math, emoji, highlighting, diagrams, maps. */
const LEAN = /^(?:mermaid|katex(?:\/.*)?|remark-math|rehype-katex|rehype-highlight|remark-emoji|leaflet|leaflet\/dist\/leaflet\.css)$/;
const LEAN_ID = "\0polvo-lean";

/**
 * They never run in a server render, and each is a large chunk (mermaid alone is megabytes).
 * They resolve to one stub that rejects, and the Markdown renderer keeps plain text.
 */
export function leanImports(): Plugin {
  return {
    name: "polvo-site:lean",
    enforce: "pre",
    resolveId: (id) => (LEAN.test(id) ? LEAN_ID : null),
    load: (id) => (id === LEAN_ID ? `throw new Error("not available in site pages");` : null),
  };
}

/** Virtual modules: the stylesheet, the server render entry, the browser entry. */
export function siteModules(o: { siteRoot: string; manifest: SiteManifest; baseCss: string; hydrate: () => number[] }): Plugin {
  const pages = o.manifest.pages.map((p) => join(o.siteRoot, p.entry));
  const ids: Record<string, string> = {
    [STYLES_MODULE]: `\0${STYLES_MODULE}`,
    [RENDER_MODULE]: `\0${RENDER_MODULE}`,
    [CLIENT_MODULE]: `\0${CLIENT_MODULE}`,
  };
  return {
    name: "polvo-site:modules",
    enforce: "pre",
    resolveId: (id) => ids[id] ?? null,
    load(id) {
      if (id === ids[STYLES_MODULE]) {
        const theme = join(o.siteRoot, "theme.css");
        const files = [kitRequire.resolve("@polvo/ui/styles.css"), o.baseCss, ...(existsSync(theme) ? [theme] : [])];
        return files.map((f) => `import ${JSON.stringify(f)};`).join("\n");
      }
      if (id === ids[RENDER_MODULE]) {
        return [
          `import { createElement } from "react";`,
          `import { renderToString } from "react-dom/server";`,
          `import { Site, Section } from "@polvo/ui";`,
          ...pages.map((file, i) => `import * as p${i} from ${JSON.stringify(file)};`),
          `export const pages = [${pages.map((_, i) => `p${i}`).join(", ")}];`,
          `export function render(i) {`,
          `  const m = pages[i];`,
          `  if (typeof m.default !== "function") throw new Error("must export a React component as its default export");`,
          `  return renderToString(createElement(m.default));`,
          `}`,
          `export const hydrates = (i) => pages[i].hydrate === true;`,
          `export function renderNotFound(locale, t) {`,
          `  return renderToString(createElement(Site, { locale }, createElement("main", { id: "main" },`,
          `    createElement(Section, { heading: t.title, headingLevel: 1, intro: t.body, align: "center" },`,
          `      createElement("a", { className: "polvo-site-button polvo-site-button--primary", href: "/" }, t.home)))));`,
          `}`,
        ].join("\n");
      }
      if (id === ids[CLIENT_MODULE]) {
        const hydrating = o.hydrate();
        return [
          `import ${JSON.stringify(STYLES_MODULE)};`,
          `import { createElement, StrictMode } from "react";`,
          `import { hydrateRoot } from "react-dom/client";`,
          `const pages = {${hydrating.map((i) => `${i}: () => import(${JSON.stringify(pages[i])})`).join(", ")}};`,
          `const root = document.getElementById("polvo-root");`,
          `const load = root ? pages[root.dataset.page] : undefined;`,
          `if (root && load) load().then((m) => hydrateRoot(root, createElement(StrictMode, null, createElement(m.default))));`,
        ].join("\n");
      }
      return null;
    },
  };
}

/**
 * Fontsource ships woff and woff2; every browser that matters takes woff2, so drop the duplicate
 * bytes. Done on the bundle: CSS `@import`s are inlined before per-module transforms see them.
 */
export function woff2Only(): Plugin {
  return {
    name: "polvo-site:woff2-only",
    enforce: "post",
    generateBundle(_opts, bundle) {
      const kept = new Set<string>();
      for (const out of Object.values(bundle)) {
        if (out.type !== "asset" || !out.fileName.endsWith(".css")) continue;
        const css = typeof out.source === "string" ? out.source : Buffer.from(out.source).toString("utf8");
        const next = css.replace(/,\s*url\(([^)]*?\.woff)\)\s*format\(["']woff["']\)/g, "");
        out.source = next;
        for (const m of next.matchAll(/url\(["']?([^)"']+\.woff)["']?\)/g)) kept.add(m[1]!.split("/").pop()!);
      }
      for (const [key, out] of Object.entries(bundle)) {
        if (out.type === "asset" && out.fileName.endsWith(".woff") && !kept.has(out.fileName.split("/").pop()!)) delete bundle[key];
      }
    },
  };
}

/** The config both builds share. */
export function sitePreset(o: { siteRoot: string; cacheDir: string; plugins: Plugin[] }): InlineConfig {
  return {
    root: o.siteRoot,
    configFile: false,
    // Never read .env files from the checkout: they are not the site's and may hold secrets.
    envDir: join(o.cacheDir, "no-env"),
    cacheDir: join(o.cacheDir, "vite"),
    logLevel: "error",
    clearScreen: false,
    publicDir: false,
    plugins: [leanImports(), kitResolve(o.siteRoot), woff2Only(), ...o.plugins],
    esbuild: { jsx: "automatic", jsxImportSource: "react", jsxDev: false },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      sourcemap: false,
      assetsInlineLimit: 0,
      cssCodeSplit: false,
      modulePreload: { polyfill: false },
      reportCompressedSize: false,
      copyPublicDir: false,
      rollupOptions: { output: { assetFileNames: "assets/[name]-[hash][extname]" } },
    },
  };
}
