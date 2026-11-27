// The dither style's mesh, read from the package's assets for tests (in the app it is fetched).
import { readFileSync } from "node:fs";

import { isDitherMesh, type DitherMesh } from "../src/dither/index.js";

let mesh: DitherMesh | null = null;

export function ditherMesh(): DitherMesh {
  if (mesh) return mesh;
  const parsed: unknown = JSON.parse(
    readFileSync(new URL("../assets/dither-mesh.json", import.meta.url), "utf8"),
  );
  if (!isDitherMesh(parsed)) throw new Error("assets/dither-mesh.json is not a mesh");
  mesh = parsed;
  return mesh;
}
