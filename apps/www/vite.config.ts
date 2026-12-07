import { basename } from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { createServer, type Alias, type Plugin, type ViteDevServer } from "vite";
import { defineConfig } from "vitest/config";

import { LEGAL_OUTLET, LEGAL_PAGES, type LegalPageName } from "./src/legal/pages";
import { jsdomStorage, workspaceSource } from "../../vitest.shared.js";

const page = (file: string) => fileURLToPath(new URL(`./${file}`, import.meta.url));

/**
 * /terms and /privacy read without JavaScript: the page (src/prerender.tsx) is rendered into
 * #root of terms.html and privacy.html, by the dev server and by the build. The build has no
 * server, so it starts one of its own for the render (same root and aliases, no listening port)
 * and closes it when the bundle is written.
 */
function legalPages(): Plugin {
  let build: { root: string; alias: Alias[] } | null = null;
  let renderer: ViteDevServer | null = null;

  async function render(server: ViteDevServer, name: LegalPageName): Promise<string> {
    const mod = (await server.ssrLoadModule("/src/prerender.tsx")) as {
      renderLegalPage: (page: LegalPageName) => string;
    };
    return mod.renderLegalPage(name);
  }

  return {
    name: "polvo-www:legal",
    configResolved(config) {
      build = config.command === "build" ? { root: config.root, alias: [...config.resolve.alias] } : null;
    },
    async buildStart() {
      if (!build || renderer) return;
      renderer = await createServer({
        configFile: false,
        root: build.root,
        resolve: { alias: build.alias },
        appType: "custom",
        logLevel: "error",
        clearScreen: false,
        server: { middlewareMode: true, hmr: false, ws: false, watch: null },
        optimizeDeps: { noDiscovery: true, include: [] },
      });
    },
    async closeBundle() {
      await renderer?.close();
      renderer = null;
    },
    transformIndexHtml: {
      order: "pre",
      async handler(html, ctx) {
        const name = basename(ctx.filename, ".html");
        if (!(LEGAL_PAGES as readonly string[]).includes(name)) return html;
        if (!html.includes(LEGAL_OUTLET)) {
          throw new Error(`${name}.html has no ${LEGAL_OUTLET} in #root for the rendered page`);
        }
        const server = ctx.server ?? renderer;
        if (!server) throw new Error(`no server to render ${name}.html with`);
        return html.replace(LEGAL_OUTLET, await render(server, name as LegalPageName));
      },
    },
  };
}

/** What the kit's Markdown loads on demand that no legal page uses: math, emoji, code highlighting, diagrams, maps. */
const LEAN = /^(?:mermaid|katex(?:\/.*)?|remark-math|rehype-katex|rehype-highlight|remark-emoji|leaflet(?:\/.*)?)$/;
const LEAN_ID = "\0polvo-www-lean";

/**
 * Those modules are each a large chunk (mermaid alone is megabytes), and the site never asks for
 * them: docs/legal has no math, emoji, labelled code or diagrams. They resolve to one stub that
 * rejects, and Markdown keeps the plain text. Same as packages/site-kit/src/vite.ts (leanImports).
 */
function leanImports(): Plugin {
  return {
    name: "polvo-www:lean",
    enforce: "pre",
    resolveId: (id) => (LEAN.test(id) ? LEAN_ID : null),
    // syntheticNamedExports: a named import (`import { map } from "leaflet"`) binds to the
    // default object instead of failing the build; the module throws before anything reads it.
    load: (id) =>
      id === LEAN_ID
        ? { code: `throw new Error("not available on polvo.work");\nexport default {};`, syntheticNamedExports: true }
        : null,
  };
}

// Dev ports are fixed per app (www 4400, web 4410, api 4420): fail loudly instead of drifting.
export default defineConfig({
  plugins: [leanImports(), react(), legalPages()],
  // Tests read the workspace packages from source (no build needed); dev and build keep `dist/`.
  ...(process.env.VITEST ? { resolve: { alias: workspaceSource } } : {}),
  // Four pages, one app: /waitlist has its own title, description and canonical (waitlist.html);
  // /terms and /privacy are docs/legal, rendered into their pages (legalPages above).
  build: {
    rollupOptions: {
      input: {
        main: page("index.html"),
        waitlist: page("waitlist.html"),
        ...Object.fromEntries(LEGAL_PAGES.map((name) => [name, page(`${name}.html`)])),
      },
    },
  },
  server: { port: 4400, strictPort: true },
  preview: { port: 4400, strictPort: true },
  test: {
    ...jsdomStorage,
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    css: false,
    // `turbo run test` runs 4 packages at once (turbo.json): 2 workers each fits an 8-core machine.
    maxWorkers: 2,
    // Each App test renders the whole landing page in jsdom (and the scene tests step it 600
    // times); next to other packages that passes the 5 s default. Same room as apps/web.
    testTimeout: 20_000,
  },
});
