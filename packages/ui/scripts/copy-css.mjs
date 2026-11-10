// Ships CSS: copies every src/**/*.css into dist/ keeping structure, so
// dist/styles.css and its relative @imports resolve for consumers.
import { cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
await cp(join(root, "src"), join(root, "dist"), {
  recursive: true,
  filter: (src) => !/\.(tsx?|test\.\w+)$/.test(src),
});
