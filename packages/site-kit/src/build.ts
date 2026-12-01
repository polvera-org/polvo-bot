/**
 * `polvo-site build`: renders every page of the manifest to static HTML (React on the server,
 * at build time), bundles the CSS, and the browser JS only for pages that `export const
 * hydrate = true`. Output, relative to the checkout:
 *
 *   .polvo/out/site/index.html            one <path>/index.html per page, plus 404.html
 *   .polvo/out/site/assets/<name>-<hash>  CSS, fonts, images, JS when a page hydrates
 *   .polvo/out/site/<files from public/>
 *
 * Every URL in the output is relative, so the site works under any prefix. Ported from ref-a
 * `ssg.ts`; the image pipeline (sharp) and the font picker are not ported.
 */
import { randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { build, mergeConfig, type InlineConfig, type Rollup } from "vite";

import { CACHE_DIR, DEFAULT_OUT_DIR, DEFAULT_SITE_DIR, SiteError, type ProgressFn } from "./common.js";
import { readManifest, type SiteManifest } from "./manifest.js";
import { CLIENT_MODULE, RENDER_MODULE, STYLES_MODULE, sitePreset, siteModules } from "./vite.js";

export interface BuildOptions {
  /** The checkout (working directory). Default `process.cwd()`. */
  cwd?: string;
  /** Site folder, relative to `cwd`. Default `site`. */
  dir?: string;
  /** Output folder, relative to `cwd`. Default `.polvo/out/site`. */
  out?: string;
  progress?: ProgressFn;
}

export interface BuildResult {
  outDir: string;
  pages: string[];
  files: number;
  bytes: number;
  hydrated: boolean;
}

interface RenderModule {
  render(i: number): string;
  hydrates(i: number): boolean;
  renderNotFound(locale: string, t: { title: string; body: string; home: string }): string;
}

const NOT_FOUND = {
  en: { title: "Page not found", body: "That page doesn't exist.", home: "Go to the home page" },
  "pt-BR": { title: "Página não encontrada", body: "Essa página não existe.", home: "Ir para a página inicial" },
} as const;

const BASE_CSS = `/* polvo-site base: the page around <Site> */\nhtml, body { margin: 0; padding: 0; }\n`;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** `/about/` → `about/index.html`. */
const pageFile = (path: string) => (path === "/" ? "index.html" : `${path.replace(/^\/+|\/+$/g, "")}/index.html`);

/**
 * Rewrites root-relative URLs (`/assets/x.css`, `/about/`) in attributes to paths relative to a
 * file `depth` folders deep, so the page works under any URL prefix. Protocol-relative (`//`)
 * and absolute URLs are left alone.
 */
export function relativizeHtml(html: string, depth: number): string {
  const up = depth === 0 ? "./" : "../".repeat(depth);
  const fix = (url: string) => (url.startsWith("/") && !url.startsWith("//") ? up + url.slice(1) : url);
  return html
    .replace(/(\s(?:href|src|poster|action|data)=")([^"]*)"/g, (_m, pre: string, url: string) => `${pre}${fix(url)}"`)
    .replace(/(\s(?:srcset|imagesrcset)=")([^"]*)"/g, (_m, pre: string, set: string) => {
      const out = set
        .split(",")
        .map((c) => {
          const t = c.trim();
          const [u = "", ...rest] = t.split(/\s+/);
          return [fix(u), ...rest].join(" ");
        })
        .join(", ");
      return `${pre}${out}"`;
    });
}

function toBuildError(err: unknown, root: string): SiteError {
  if (err instanceof SiteError) return err;
  const e = err as { message?: unknown; id?: unknown; loc?: { line?: number } };
  const message = (typeof e.message === "string" ? e.message : "Build failed")
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split("\n")[0]!;
  const where = typeof e.id === "string" && existsSync(e.id) ? `${relative(root, e.id)}${e.loc?.line ? `:${e.loc.line}` : ""}: ` : "";
  return new SiteError("build_failed", `${where}${message}`, { cause: err });
}

async function runBuild(config: InlineConfig, root: string): Promise<Rollup.RollupOutput> {
  try {
    const result = await build(config);
    return (Array.isArray(result) ? result[0] : result) as Rollup.RollupOutput;
  } catch (err) {
    throw toBuildError(err, root);
  }
}

/** Regular files under `dir`, relative, `/`-separated. Links and dotfiles are skipped. */
async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function renderDocument(d: {
  manifest: SiteManifest;
  index: number | null;
  title: string;
  description: string;
  body: string;
  css: string[];
  script: string | null;
}): string {
  const { manifest } = d;
  const scheme = { system: "light dark", light: "light", dark: "dark" }[manifest.colorScheme];
  const theme = manifest.colorScheme === "system" ? "" : ` data-theme="${manifest.colorScheme}"`;
  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${escapeHtml(d.title)}</title>`,
    `<meta name="description" content="${escapeHtml(d.description)}">`,
    `<meta name="color-scheme" content="${scheme}">`,
    ...(manifest.favicon ? [`<link rel="icon" href="/${escapeHtml(manifest.favicon.replace(/^public\//, ""))}">`] : []),
    ...d.css.map((href) => `<link rel="stylesheet" href="${href}">`),
    ...(d.script ? [`<script type="module" src="${d.script}"></script>`] : []),
  ];
  const page = d.index === null ? "" : ` data-page="${d.index}"`;
  return (
    `<!doctype html>\n<html lang="${manifest.lang}"${theme}>\n<head>\n${head.join("\n")}\n</head>\n` +
    `<body>\n<div id="polvo-root"${page}>${d.body}</div>\n</body>\n</html>\n`
  );
}

async function copyInto(from: string, to: string, keep: (name: string) => boolean, what: string): Promise<void> {
  if (!existsSync(from)) return;
  for (const rel of await listFiles(from)) {
    if (!keep(rel)) continue;
    const dest = join(to, rel);
    if (existsSync(dest)) {
      const same = (await readFile(dest)).equals(await readFile(join(from, rel)));
      if (same) continue;
      throw new SiteError("build_failed", `${what}${rel} clashes with a file the build generates. Rename it.`);
    }
    if ((await lstat(join(from, rel))).isSymbolicLink()) continue;
    await mkdir(dirname(dest), { recursive: true });
    await cp(join(from, rel), dest);
  }
}

/** Every relative asset URL in the HTML and CSS must exist in the output. */
async function verifyReferences(outDir: string, files: string[]): Promise<void> {
  const present = new Set(files);
  for (const file of files.filter((f) => /\.(html|css)$/.test(f))) {
    const text = await readFile(join(outDir, file), "utf8");
    const base = dirname(file);
    const urls = file.endsWith(".css")
      ? [...text.matchAll(/url\(\s*['"]?([^'")]+)/g)].map((m) => m[1]!)
      : [...text.matchAll(/\s(?:href|src)="([^"]+)"/g)].map((m) => m[1]!);
    for (const url of urls) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|data:)/i.test(url)) continue;
      if (url.startsWith("/")) throw new SiteError("output_invalid", `${file} has a root-relative URL ${url}; it would break under the page's address.`);
      const path = join(base, url.split(/[?#]/)[0]!).split(sep).join("/");
      if (path.startsWith("assets/") && !present.has(path)) {
        throw new SiteError("output_invalid", `${file} refers to ${url}, which was not built.`);
      }
    }
  }
}

export async function buildSite(opts: BuildOptions = {}): Promise<BuildResult> {
  const progress = opts.progress ?? (() => undefined);
  const cwd = realpathSync(resolve(opts.cwd ?? process.cwd()));
  const siteDir = resolve(cwd, opts.dir ?? DEFAULT_SITE_DIR);
  if (!existsSync(siteDir)) throw new SiteError("manifest_invalid", `There is no site folder at ${opts.dir ?? DEFAULT_SITE_DIR}. Create one with \`polvo-site new\`.`);
  const siteRoot = realpathSync(siteDir);
  const outDir = resolve(cwd, opts.out ?? DEFAULT_OUT_DIR);
  const cacheDir = join(cwd, CACHE_DIR);
  if (!outDir.startsWith(cwd + sep)) throw new SiteError("usage", "--out must be a folder inside the working directory.");

  progress("Reading the site settings");
  const manifest = await readManifest(siteRoot);

  // `.polvo/` is scratch and output: ignored by git without touching the checkout's .gitignore.
  await mkdir(join(cwd, ".polvo"), { recursive: true });
  await writeFile(join(cwd, ".polvo", ".gitignore"), "*\n");
  await mkdir(join(cacheDir, "no-env"), { recursive: true });
  const baseCss = join(cacheDir, "base.css");
  await writeFile(baseCss, BASE_CSS);

  let hydrating: number[] = [];
  const modules = siteModules({ siteRoot, manifest, baseCss, hydrate: () => hydrating });
  const preset = sitePreset({ siteRoot, cacheDir, plugins: [modules] });

  // 1. Server render bundle: every page plus React and @polvo/ui, self-contained.
  progress(`Compiling ${manifest.pages.length} page${manifest.pages.length === 1 ? "" : "s"}`);
  const ssrDir = join(cacheDir, "ssr");
  await runBuild(
    mergeConfig(preset, {
      base: "/",
      ssr: { noExternal: true, target: "node" },
      build: {
        ssr: true,
        outDir: ssrDir,
        emptyOutDir: true,
        ssrEmitAssets: true,
        rollupOptions: {
          input: { render: RENDER_MODULE },
          output: { format: "es", entryFileNames: "[name].mjs", chunkFileNames: "chunks/[name]-[hash].mjs" },
        },
      },
    } satisfies InlineConfig),
    siteRoot,
  );

  // 2. Render each page.
  progress("Rendering pages");
  let mod: RenderModule;
  try {
    mod = (await import(`${pathToFileURL(join(ssrDir, "render.mjs")).href}?run=${randomUUID()}`)) as RenderModule;
  } catch (err) {
    throw new SiteError("build_failed", `The pages failed to load: ${(err as Error).message.split("\n")[0]}`, { cause: err });
  }
  const rendered = manifest.pages.map((page, i) => {
    try {
      return { page, i, body: mod.render(i), hydrate: mod.hydrates(i) };
    } catch (err) {
      throw new SiteError("build_failed", `${page.entry} failed to render: ${(err as Error).message.split("\n")[0]}`, {
        cause: err,
      });
    }
  });
  const notFound = mod.renderNotFound(manifest.lang, NOT_FOUND[manifest.lang]);
  hydrating = rendered.filter((r) => r.hydrate).map((r) => r.i);

  // 3. Styles always; the browser script only when a page asked for it.
  const hydrated = hydrating.length > 0;
  progress(hydrated ? "Bundling styles and scripts" : "Bundling styles");
  const clientDir = join(cacheDir, "client");
  await runBuild(
    mergeConfig(preset, {
      base: "./",
      build: {
        outDir: clientDir,
        emptyOutDir: true,
        manifest: true,
        rollupOptions: {
          input: { main: hydrated ? CLIENT_MODULE : STYLES_MODULE },
          output: { entryFileNames: "assets/[name]-[hash].js", chunkFileNames: "assets/[name]-[hash].js" },
        },
      },
    } satisfies InlineConfig),
    siteRoot,
  );
  const clientManifest = JSON.parse(await readFile(join(clientDir, ".vite", "manifest.json"), "utf8")) as Record<
    string,
    { file: string; isEntry?: boolean; css?: string[] }
  >;
  const entry = Object.values(clientManifest).find((c) => c.isEntry);
  if (!entry) throw new SiteError("output_invalid", "The bundler produced no entry.");
  const css = existsSync(join(clientDir, "assets"))
    ? (await readdir(join(clientDir, "assets"))).filter((n) => n.endsWith(".css")).map((n) => `/assets/${n}`)
    : [];

  // 4. Write the output.
  progress("Writing the site files");
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  for (const r of rendered) {
    const file = pageFile(r.page.path);
    const depth = file.split("/").length - 1;
    const html = renderDocument({
      manifest,
      index: r.i,
      title: r.page.title === manifest.title ? r.page.title : `${r.page.title} | ${manifest.title}`,
      description: r.page.description,
      body: r.body,
      css,
      script: r.hydrate ? `/${entry.file}` : null,
    });
    await mkdir(dirname(join(outDir, file)), { recursive: true });
    await writeFile(join(outDir, file), relativizeHtml(html, depth));
  }
  const t = NOT_FOUND[manifest.lang];
  await writeFile(
    join(outDir, "404.html"),
    relativizeHtml(renderDocument({ manifest, index: null, title: t.title, description: t.body, body: notFound, css, script: null }), 0),
  );
  await copyInto(join(ssrDir, "assets"), join(outDir, "assets"), (n) => !/\.(css|m?js)$/.test(n), "assets/");
  await copyInto(join(clientDir, "assets"), join(outDir, "assets"), (n) => hydrated || !/\.m?js$/.test(n), "assets/");
  const publicDir = join(siteRoot, "public");
  if (existsSync(join(publicDir, "assets"))) throw new SiteError("build_failed", "public/assets/ is reserved for built files. Move those files elsewhere.");
  await copyInto(publicDir, outDir, () => true, "public/");

  // A 404 page served under a deep URL resolves its relative links from that URL, so it links
  // assets from the site root only when served at the root. Keep it, it is a fallback.
  const files = await listFiles(outDir);
  await verifyReferences(outDir, files.filter((f) => f !== "404.html"));
  let bytes = 0;
  for (const f of files) bytes += (await stat(join(outDir, f))).size;
  progress(`Built ${rendered.length} page${rendered.length === 1 ? "" : "s"}, ${files.length} files, ${(bytes / 1024).toFixed(0)} KB`);
  return { outDir, pages: rendered.map((r) => r.page.path), files: files.length, bytes, hydrated };
}
