// Guard: the engine restates the wire shapes, size limits and path rules of `@polvo/shared` (it
// does not depend on that package). This is the one place that sees both, so a drift fails here.
import {
  FOLDER_IMAGE_MAX_BYTES as ENGINE_IMAGE_MAX,
  FOLDER_LIST_MAX as ENGINE_LIST_MAX,
  FOLDER_RAW_MAX_BYTES as ENGINE_RAW_MAX,
  FOLDER_TEXT_MAX_BYTES as ENGINE_TEXT_MAX,
  spaceFilesPathAllowed,
  type Engine,
} from "@polvo/engine";
import {
  FOLDER_IMAGE_MAX_BYTES,
  FOLDER_LIST_MAX,
  FOLDER_PATH_MAX,
  FOLDER_RAW_MAX_BYTES,
  FOLDER_TEXT_MAX_BYTES,
  folderDiskFileSchema,
  folderDiskTreeSchema,
  folderFileSchema,
  folderSourceSchema,
  folderTreeSchema,
  isSpaceFilesPathAllowed,
  spaceFilesFileSchema,
  spaceFilesRootsSchema,
  spaceFilesTreeSchema,
} from "@polvo/shared";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { z } from "zod";

/** True when each type is assignable to the other: the same shape, however the union is cut. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** True when `A` can be sent where `B` is expected (the space files reader sends a subset of kinds). */
type Extends<A, B> = [A] extends [B] ? true : false;
type Out<F> = F extends (...a: never[]) => Promise<infer R> ? R : never;
type Sessions = Engine["sessions"];
type SpaceFiles = Engine["spaceFiles"];

describe("engine and shared agree on the folder contract", () => {
  it("answer shapes are the same type, both ways", () => {
    expectTypeOf<Same<Out<Sessions["folderTree"]>, z.infer<typeof folderTreeSchema>>>().toEqualTypeOf<true>();
    expectTypeOf<Same<Out<Sessions["folderFile"]>, z.infer<typeof folderFileSchema>>>().toEqualTypeOf<true>();
    expectTypeOf<Same<Out<Sessions["folderSource"]>, z.infer<typeof folderSourceSchema>>>().toEqualTypeOf<true>();
    expectTypeOf<Same<Out<Sessions["diskTree"]>, z.infer<typeof folderDiskTreeSchema>>>().toEqualTypeOf<true>();
    expectTypeOf<Same<Out<Sessions["diskFile"]>, z.infer<typeof folderDiskFileSchema>>>().toEqualTypeOf<true>();
    expectTypeOf<Extends<Out<SpaceFiles["tree"]>, z.infer<typeof spaceFilesTreeSchema>>>().toEqualTypeOf<true>();
    expectTypeOf<Extends<Out<SpaceFiles["file"]>, z.infer<typeof spaceFilesFileSchema>>>().toEqualTypeOf<true>();
    expectTypeOf<Same<Out<SpaceFiles["roots"]>, z.infer<typeof spaceFilesRootsSchema>["roots"]>>().toEqualTypeOf<true>();
  });

  it("size limits are equal", () => {
    expect(ENGINE_LIST_MAX).toBe(FOLDER_LIST_MAX);
    expect(ENGINE_TEXT_MAX).toBe(FOLDER_TEXT_MAX_BYTES);
    expect(ENGINE_IMAGE_MAX).toBe(FOLDER_IMAGE_MAX_BYTES);
    expect(ENGINE_RAW_MAX).toBe(FOLDER_RAW_MAX_BYTES);
  });

  it("the space files path rule: the engine never allows what shared refuses", () => {
    const handle = "shared";
    const cases = [
      "",
      handle,
      `${handle}/a.md`,
      `${handle}/a/b.md`,
      `${handle}/.git/x`,
      `${handle}/.hidden`,
      `${handle}//b`,
      `${handle}/../x`,
      `${handle}/./x`,
      `${handle}/a\\b`,
      `${handle}/a\0b`,
      `${handle}/`,
      "-x/a",
      "Shared/a",
      "former-0123456789ab/a.md",
      "former-0123456789a/a.md",
      "agent-slug/notes/x.md",
      "../x",
      "/shared/a",
      `${handle}/${"a".repeat(FOLDER_PATH_MAX)}`,
      "x".repeat(FOLDER_PATH_MAX + 1),
    ];
    for (const p of cases) {
      if (spaceFilesPathAllowed(p)) expect(isSpaceFilesPathAllowed(p), JSON.stringify(p)).toBe(true);
    }
    // Where they differ on purpose: the engine also refuses a "-" segment below the handle.
    expect(isSpaceFilesPathAllowed(`${handle}/-x`)).toBe(true);
    expect(spaceFilesPathAllowed(`${handle}/-x`)).toBe(false);
    // And on the plain cases they agree.
    for (const p of [handle, `${handle}/a.md`, `${handle}/.git/x`, `${handle}//b`, `${handle}/../x`, "", "-x/a"])
      expect(spaceFilesPathAllowed(p), JSON.stringify(p)).toBe(isSpaceFilesPathAllowed(p));
  });
});
