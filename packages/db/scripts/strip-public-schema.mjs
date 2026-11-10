/**
 * Post-processes generated tenant migrations: drizzle-kit qualifies FK targets and
 * sequences as `"public".`, but tenant tables live in a per-space schema applied with
 * `search_path` pinned to it. Stripping the qualifier lets references resolve through
 * `search_path`. Idempotent.
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tenantDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle", "tenant");
const files = readdirSync(tenantDir).filter((f) => f.endsWith(".sql"));

for (const file of files) {
  const path = join(tenantDir, file);
  const src = readFileSync(path, "utf8");
  const out = src.replaceAll('"public".', "");
  if (out !== src) {
    writeFileSync(path, out);
    console.log(`stripped public qualifier: drizzle/tenant/${file}`);
  }
}
