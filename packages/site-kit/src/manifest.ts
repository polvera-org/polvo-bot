import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { MANIFEST_FILE, SiteError } from "./common.js";

/** `polvo.site.json`. Ported from ref-a's site manifest, without the kit version and fonts. */
export interface SiteManifest {
  version: 1;
  /** Becomes the page name on publish: lowercase letters, digits and hyphens. */
  name: string;
  title: string;
  description: string;
  lang: "en" | "pt-BR";
  colorScheme: "system" | "light" | "dark";
  pages: SitePage[];
  /** A file under `public/`. */
  favicon?: string;
}

export interface SitePage {
  /** `/`, `/about/`, `/menu/drinks/`. */
  path: string;
  title: string;
  description: string;
  /** `src/pages/<Name>.tsx`. */
  entry: string;
}

export const SITE_NAME_RE = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;
const PAGE_PATH_RE = /^\/(?:[a-z0-9][a-z0-9-]*\/)*$/;
const ENTRY_RE = /^src\/pages\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:tsx|jsx)$/;
const PUBLIC_RE = /^public\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

/** `/about` → `/about/`. */
export const normalizePagePath = (p: string) => (p.endsWith("/") ? p : `${p}/`);

function fail(problem: string): never {
  throw new SiteError("manifest_invalid", `${MANIFEST_FILE}: ${problem}`);
}

const str = (v: unknown, field: string, max: number): string => {
  if (typeof v !== "string" || v.trim() === "" || v.length > max) fail(`"${field}" must be text of 1 to ${max} characters.`);
  return v;
};

/** Validates a parsed manifest. Messages name the field so an agent can fix it. */
export function parseManifest(json: unknown): SiteManifest {
  if (typeof json !== "object" || json === null || Array.isArray(json)) fail("must be a JSON object.");
  const m = json as Record<string, unknown>;
  const known = new Set(["version", "name", "title", "description", "lang", "colorScheme", "pages", "favicon"]);
  for (const k of Object.keys(m)) if (!known.has(k)) fail(`unknown field "${k}".`);
  if (m.version !== 1) fail(`"version" must be 1.`);
  if (typeof m.name !== "string" || !SITE_NAME_RE.test(m.name)) {
    fail(`"name" must be 2 to 32 lowercase letters, digits or hyphens, starting with a letter (it becomes the page's address).`);
  }
  const lang = m.lang ?? "en";
  if (lang !== "en" && lang !== "pt-BR") fail(`"lang" must be "en" or "pt-BR".`);
  const colorScheme = m.colorScheme ?? "system";
  if (colorScheme !== "system" && colorScheme !== "light" && colorScheme !== "dark") fail(`"colorScheme" must be "system", "light" or "dark".`);
  if (!Array.isArray(m.pages) || m.pages.length === 0 || m.pages.length > 50) fail(`"pages" must list 1 to 50 pages.`);
  const seen = new Set<string>();
  const pages = m.pages.map((raw, i): SitePage => {
    if (typeof raw !== "object" || raw === null) fail(`pages[${i}] must be an object.`);
    const p = raw as Record<string, unknown>;
    for (const k of Object.keys(p)) if (!["path", "title", "description", "entry"].includes(k)) fail(`pages[${i}] has an unknown field "${k}".`);
    if (typeof p.path !== "string") fail(`pages[${i}].path is missing.`);
    const path = normalizePagePath(p.path);
    if (!PAGE_PATH_RE.test(path)) fail(`pages[${i}].path "${p.path}" must look like "/" or "/about/" (lowercase, digits, hyphens).`);
    if (seen.has(path)) fail(`two pages use the path "${path}".`);
    seen.add(path);
    if (typeof p.entry !== "string" || !ENTRY_RE.test(p.entry)) fail(`pages[${i}].entry must be a file like "src/pages/Home.tsx".`);
    return {
      path,
      title: str(p.title, `pages[${i}].title`, 120),
      description: str(p.description ?? p.title, `pages[${i}].description`, 300),
      entry: p.entry,
    };
  });
  if (!seen.has("/")) fail(`there must be a home page with "path": "/".`);
  if (m.favicon !== undefined && (typeof m.favicon !== "string" || !PUBLIC_RE.test(m.favicon) || m.favicon.split("/").includes(".."))) {
    fail(`"favicon" must be a file under public/, like "public/favicon.svg".`);
  }
  return {
    version: 1,
    name: m.name,
    title: str(m.title, "title", 120),
    description: str(m.description ?? m.title, "description", 300),
    lang,
    colorScheme,
    pages,
    ...(typeof m.favicon === "string" ? { favicon: m.favicon } : {}),
  };
}

export async function readManifest(siteDir: string): Promise<SiteManifest> {
  let raw: string;
  try {
    raw = await readFile(join(siteDir, MANIFEST_FILE), "utf8");
  } catch (err) {
    throw new SiteError("manifest_invalid", `${MANIFEST_FILE} is missing in ${siteDir}. Create the site with \`polvo-site new\`.`, {
      cause: err,
    });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new SiteError("manifest_invalid", `${MANIFEST_FILE} is not valid JSON.`, { cause: err });
  }
  const manifest = parseManifest(json);
  for (const page of manifest.pages) {
    if (!existsSync(join(siteDir, page.entry))) fail(`page ${page.path} points at ${page.entry}, which does not exist.`);
  }
  if (manifest.favicon && !existsSync(join(siteDir, manifest.favicon))) fail(`"favicon" ${manifest.favicon} does not exist.`);
  return manifest;
}
