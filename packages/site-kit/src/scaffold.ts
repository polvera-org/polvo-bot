import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import { DEFAULT_SITE_DIR, MANIFEST_FILE, SiteError, TEMPLATE_DIR, kitRequire } from "./common.js";
import { SITE_NAME_RE } from "./manifest.js";

/** `polvo-site new`: copies the starter template into an empty folder and names it. */
export async function newSite(o: { cwd?: string; dir?: string; name?: string; title?: string; lang?: string } = {}): Promise<string> {
  const cwd = resolve(o.cwd ?? process.cwd());
  const target = resolve(cwd, o.dir ?? DEFAULT_SITE_DIR);
  if (target !== cwd && !target.startsWith(cwd + sep)) throw new SiteError("usage", "The site folder must be inside the working directory.");
  if (existsSync(target) && (await readdir(target)).length > 0) {
    throw new SiteError("usage", `${o.dir ?? DEFAULT_SITE_DIR} already has files. Edit that site, or pick an empty folder.`);
  }
  const lang = o.lang ?? "en";
  if (lang !== "en" && lang !== "pt-BR") throw new SiteError("usage", `--lang must be "en" or "pt-BR".`);
  const name = o.name ?? "my-site";
  if (!SITE_NAME_RE.test(name)) {
    throw new SiteError("usage", "--name must be 2 to 32 lowercase letters, digits or hyphens, starting with a letter.");
  }
  await mkdir(target, { recursive: true });
  await cp(TEMPLATE_DIR, target, { recursive: true });
  const file = join(target, MANIFEST_FILE);
  const manifest = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  Object.assign(manifest, { name, title: o.title ?? "My Site", lang });
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return target;
}

export interface BlockDoc {
  name: string;
  summary: string;
  doc: string;
}

/** The `USAGE.md` of every `@polvo/ui` site block, read from the installed kit. */
export async function loadBlockDocs(): Promise<BlockDoc[]> {
  const blocksDir = join(dirname(kitRequire.resolve("@polvo/ui")), "blocks");
  const out: BlockDoc[] = [];
  for (const name of (await readdir(blocksDir)).sort()) {
    const usage = join(blocksDir, name, "USAGE.md");
    if (!existsSync(usage)) continue;
    const doc = await readFile(usage, "utf8");
    const summary = doc
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "" && !l.startsWith("#")) ?? "";
    out.push({ name, summary, doc });
  }
  return out;
}

export function formatBlockIndex(docs: BlockDoc[]): string {
  return [
    "Blocks from @polvo/ui (import { Name } from \"@polvo/ui\"). Every page wraps them in <Site>.",
    "",
    ...docs.map((d) => `  ${d.name.padEnd(14)} ${d.summary}`),
    "",
    "Details and examples: polvo-site blocks <Name>",
  ].join("\n");
}

export function findBlockDoc(docs: BlockDoc[], name: string): BlockDoc {
  const found = docs.find((d) => d.name.toLowerCase() === name.toLowerCase());
  if (!found) throw new SiteError("usage", `There is no block "${name}". Blocks: ${docs.map((d) => d.name).join(", ")}.`);
  return found;
}
