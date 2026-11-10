// Ships CSS (and the vendored polvera engine with its types): copies every non-TS file from src/
// into dist/ keeping structure, so dist/styles.css and its relative @imports resolve for
// consumers. Hand-written `.d.ts` files (vendor types) are copied too: tsc does not emit them.
import { cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await cp(join(root, "src"), join(root, "dist"), {
  recursive: true,
  filter: (src) => src.endsWith(".d.ts") || !/\.(tsx?|test\.\w+)$/.test(src),
});
