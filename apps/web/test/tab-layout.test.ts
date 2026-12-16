// `/api/me/tab-layout` on the mock: the same shapes as the server. No row is rev 0, a PUT replaces
// the whole document and counts `rev` (last write wins), spaces do not share a row, and a document
// the shared schema refuses is the same 400.
import { MAX_TABS } from "@polvo/shared";
import { describe, expect, it } from "vitest";

import { getTabLayout, putTabLayout } from "../src/api/tabLayout";
import { SPACE } from "../src/mock/fixtures/ids";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { startMockServer } from "./helpers";

const tab = (
  n: number,
  content: string | null = `5b1c2d3e-0000-4000-8000-${String(n).padStart(12, "0")}`,
) => ({
  id: `0b0e5f6e-3c1d-4a53-9a55-${String(n).padStart(12, "0")}`,
  at: 1797400000000 + n,
  name: null,
  focus: `pane_${String(n).padStart(4, "0")}`,
  root: { t: "leaf" as const, id: `pane_${String(n).padStart(4, "0")}`, c: content },
});
const layout = (...ns: number[]) => ({ v: 2 as const, tabs: ns.map((n) => tab(n)) });

function setup() {
  startMockServer();
  setActiveSpaceId(SPACE.polvera);
}

describe("tab-layout on the mock", () => {
  it("no row is rev 0 and no layout", async () => {
    setup();
    expect(await getTabLayout()).toEqual({ rev: 0, updatedAt: null, layout: null });
  });

  it("last write wins: two PUTs, then a GET returns the second with rev 2", async () => {
    setup();
    expect(await putTabLayout({ layout: layout(1, 2) })).toMatchObject({
      rev: 1,
      layout: layout(1, 2),
    });
    const second = await putTabLayout({ layout: layout(3) });
    expect(second.rev).toBe(2);
    expect(await getTabLayout()).toEqual({
      rev: 2,
      updatedAt: second.updatedAt,
      layout: layout(3),
    });
  });

  it("a space has its own row", async () => {
    setup();
    await putTabLayout({ layout: layout(1) });
    setActiveSpaceId(SPACE.mavu);
    expect(await getTabLayout()).toEqual({ rev: 0, updatedAt: null, layout: null });
    await putTabLayout({ layout: layout(2) });
    setActiveSpaceId(SPACE.polvera);
    expect(await getTabLayout()).toMatchObject({ rev: 1, layout: layout(1) });
  });

  it.each([
    ["no layout", {}],
    ["a wrong version", { layout: { v: 1, tabs: [] } }],
    ["too many tabs", { layout: layout(...Array.from({ length: MAX_TABS + 1 }, (_, i) => i + 1)) }],
    ["a NUL", { layout: { v: 2, tabs: [tab(1, "a\u0000b")] } }],
    ["a lone surrogate", { layout: { v: 2, tabs: [tab(1, "a\ud800b")] } }],
    ["a user id in the body", { layout: layout(1), userId: "x" }],
  ])("refuses %s with a 400 and keeps the stored layout", async (_name, body) => {
    setup();
    await putTabLayout({ layout: layout(1) });
    await expect(putTabLayout(body as never)).rejects.toMatchObject({
      status: 400,
      code: "validation_error",
    });
    expect(await getTabLayout()).toMatchObject({ rev: 1, layout: layout(1) });
  });
});
