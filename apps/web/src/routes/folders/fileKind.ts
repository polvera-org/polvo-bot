import { FileIcon } from "@phosphor-icons/react/dist/csr/File";
import { FileCodeIcon } from "@phosphor-icons/react/dist/csr/FileCode";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { ImageIcon } from "@phosphor-icons/react/dist/csr/Image";
import type { Icon as PhosphorIcon } from "@phosphor-icons/react";

/**
 * What a file name says about how to show it (pure). A language is a highlight.js id that
 * `CodeView` knows ("lowlight" common set); "markdown" means render it, with a Source toggle.
 * Unknown names, and `.env` files, have none: plain numbered text.
 */

export type FileLanguage = string;

const BY_NAME: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
};

const BY_EXT: Record<string, FileLanguage> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  json: "json",
  css: "css",
  scss: "scss",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  ini: "ini",
  py: "python",
  go: "go",
  rs: "rust",
  rb: "ruby",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  sql: "sql",
  c: "c",
  h: "c",
  cpp: "cpp",
  cs: "csharp",
  php: "php",
  jsonc: "json",
  cc: "cpp",
  hpp: "cpp",
  lua: "lua",
  vue: "xml",
  svelte: "xml",
  graphql: "graphql",
  gql: "graphql",
};

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const isEnv = (name: string) => name === ".env" || name.startsWith(".env.");

/** Language id, "markdown", or null (no highlighting). */
export function languageOf(path: string): FileLanguage | null {
  const name = baseName(path).toLowerCase();
  if (isEnv(name)) return null;
  const byName = BY_NAME[name];
  if (byName) return byName;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return BY_EXT[name.slice(dot + 1)] ?? null;
}

export const isMarkdownPath = (path: string) => languageOf(path) === "markdown";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif"]);
const TEXT = new Set(["md", "mdx", "markdown", "txt", "rst", "adoc", "csv", "log"]);

/** A file's icon by its name, for the tab and the header: text, code, picture, or plain file. */
export function fileIconOf(path: string): PhosphorIcon {
  const name = baseName(path).toLowerCase();
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  if (TEXT.has(ext)) return FileTextIcon;
  if (IMAGE.has(ext) && ext !== "svg") return ImageIcon;
  if (languageOf(path) !== null) return FileCodeIcon;
  return FileIcon;
}
