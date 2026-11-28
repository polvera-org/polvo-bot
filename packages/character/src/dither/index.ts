/*
 * `@polvo/character/dither`: the `dither` style, a 3D head and shoulders printed as 1-bit dots.
 * Apps do not import this: the registry loads it (with a dynamic import, so it and its 2.1 MB
 * mesh are their own chunk and file) the first time `getStyle("dither")` is asked. It is an entry
 * of its own for tests and previews that build the style from a mesh they already have.
 */
import type { CharacterStyle } from "../contract.js";
import { isDitherMesh } from "./mesh.js";
import { createDitherStyle } from "./style.js";

export { createDitherStyle } from "./style.js";
export { isDitherMesh, type DitherMesh } from "./mesh.js";
export {
  DITHER_CRAYONS,
  DITHER_LOOK_VERSION,
  DITHER_STYLE_ID,
  ditherDefaultLook,
  ditherValuesForSeed,
  type DitherLookData,
} from "./looks.js";
export { EMOTION_POSE, POSES, STATE_POSE, type Pose, type PoseName } from "./expressions.js";

/**
 * Where the mesh is. A bundler that understands `new URL(..., import.meta.url)` (Vite does)
 * copies the file into the build and rewrites this to its address; it is never inlined.
 */
export const DITHER_MESH_URL = new URL("../../assets/dither-mesh.json", import.meta.url);

/** Fetch the mesh and build the style. Rejects when the mesh cannot be fetched or is not one. */
export async function loadDitherStyle(
  url: URL | string = DITHER_MESH_URL,
): Promise<CharacterStyle> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the dither mesh did not load (HTTP ${res.status})`);
  const mesh: unknown = await res.json();
  if (!isDitherMesh(mesh)) throw new Error("the dither mesh file is not a mesh");
  return createDitherStyle(mesh);
}
