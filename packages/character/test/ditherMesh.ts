// The dither style's mesh, read from the package's assets for tests (in the app it is fetched).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isDitherMesh, type DitherMesh } from "../src/dither/index.js";

// A path, not a URL: under jsdom `URL` is the DOM's, which `readFileSync` does not take.
const FILE = join(dirname(fileURLToPath(import.meta.url)), "../assets/dither-mesh.json");

let mesh: DitherMesh | null = null;

export function ditherMesh(): DitherMesh {
  if (mesh) return mesh;
  const parsed: unknown = JSON.parse(readFileSync(FILE, "utf8"));
  if (!isDitherMesh(parsed)) throw new Error("assets/dither-mesh.json is not a mesh");
  mesh = parsed;
  return mesh;
}
