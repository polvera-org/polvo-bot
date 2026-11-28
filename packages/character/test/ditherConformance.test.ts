// The `dither` style against the conformance suite every style must pass, on a fake WebGL (jsdom
// has none): the context checks are real, the pixels are a digest of what each frame was given.
// Its own file, so no other live character shares the page while the suite counts frames.
import { afterAll, beforeAll, describe, it } from "vitest";

import { createDitherStyle } from "../src/dither/index.js";
import { installFakeWebGL, styleConformance } from "../src/testing/index.js";
import { ditherMesh } from "./ditherMesh.js";

let restore: () => void = () => undefined;
beforeAll(() => {
  restore = installFakeWebGL();
});
afterAll(() => restore());

describe("dither style conformance", () => {
  // Each mount builds the whole figure on the CPU; a loaded test host needs the room.
  for (const c of styleConformance(createDitherStyle(ditherMesh())))
    it(c.name, () => c.run(), 120_000);
});
