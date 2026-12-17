import { describe, expect, it } from "vitest";

import {
  MAX_CONTENT_ID,
  MAX_GROUP_NAME,
  MAX_PANES,
  MAX_TABS,
  MAX_TAB_LAYOUT_BYTES,
  tabLayoutDtoSchema,
  tabLayoutPutSchema,
  tabLayoutSchema,
  type LayoutTab,
  type PaneNode,
  type TabLayout,
} from "../src/index.js";

const uuid = (n: number) => `0b0e5f6e-3c1d-4a53-9a55-${String(n).padStart(12, "0")}`;
const leaf = (id: string, c: string | null): PaneNode => ({ t: "leaf", id, c });
const pid = (n: number) => `pane_${String(n).padStart(4, "0")}`;
const chat = (n: number) => `5b1c2d3e-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A plain tab of one chat. */
const plain = (n: number): LayoutTab => ({
  id: uuid(n),
  at: 1797400000000 + n,
  name: null,
  focus: pid(n),
  root: leaf(pid(n), chat(n)),
});

/** A group of `count` chats side by side; its ids start at `base`. */
const group = (n: number, count: number, base = n * 100): LayoutTab => {
  const kids = Array.from({ length: count }, (_, i) => leaf(pid(base + i), chat(base + i)));
  return {
    id: uuid(n),
    at: 1797400000000,
    name: "Group",
    focus: pid(base),
    root: { t: "split", dir: "row", kids, sizes: kids.map(() => 1 / count) },
  };
};

/** A named tab around `root`, focused on its first leaf (so a refusal is about `root` only). */
const around = (root: PaneNode, focus = firstLeaf(root)): LayoutTab => ({
  id: uuid(1),
  at: 1,
  name: "Group",
  focus,
  root,
});
const firstLeaf = (n: PaneNode): string => (n.t === "leaf" ? n.id : firstLeaf(n.kids[0]!));

const doc = (...tabs: LayoutTab[]): TabLayout => ({ v: 2, tabs });
const ok = (d: unknown) => tabLayoutSchema.safeParse(d).success;

/** The mockup's first screen, from the blueprint. */
const mockup: TabLayout = {
  v: 2,
  tabs: [
    {
      id: "0b0e5f6e-3c1d-4a53-9a55-2f7f0f1f8a01",
      at: 1797400000000,
      name: "Tabs refactor",
      focus: "p_ayan001",
      root: {
        t: "split",
        dir: "row",
        sizes: [0.5, 0.5],
        kids: [
          leaf("p_ayan001", "5b1c2d3e-0000-4000-8000-00000000a001"),
          {
            t: "split",
            dir: "col",
            sizes: [0.6, 0.4],
            kids: [
              leaf(
                "p_file001",
                "file:7c9d0e1f-0000-4000-8000-00000000b001:apps/web/src/layout/tabs.ts",
              ),
              leaf("p_vero001", "5b1c2d3e-0000-4000-8000-00000000a002"),
            ],
          },
        ],
      },
    },
  ],
};

describe("tabLayoutSchema accepts", () => {
  it("the blueprint's mockup document", () => {
    expect(tabLayoutSchema.parse(mockup)).toEqual(mockup);
  });
  it("an empty layout, plain tabs, a group and an empty pane in a group", () => {
    expect(ok(doc())).toBe(true);
    expect(ok(doc(plain(1), plain(2), group(3, 2)))).toBe(true);
    const g = group(4, 2);
    (g.root as { kids: PaneNode[] }).kids[1] = leaf(pid(999), null);
    expect(ok(doc(g))).toBe(true);
  });
  it("the limits themselves: 12 tabs, 8 panes, a 40-character name, a 1024-character content", () => {
    expect(ok(doc(...Array.from({ length: MAX_TABS }, (_, i) => plain(i + 1))))).toBe(true);
    expect(ok(doc(group(1, MAX_PANES)))).toBe(true);
    const g = group(2, 2);
    g.name = "n".repeat(MAX_GROUP_NAME);
    expect(ok(doc(g))).toBe(true);
    const p = plain(3);
    (p.root as { c: string }).c = "c".repeat(MAX_CONTENT_ID);
    expect(ok(doc(p))).toBe(true);
  });
  it("8 panes nested as deep as a valid tree can go", () => {
    // row > col > row > col > row > col > row > col: seven splits, eight leaves.
    let n: PaneNode = leaf(pid(7), chat(7));
    const dirs = ["col", "row", "col", "row", "col", "row", "col"] as const;
    dirs.forEach((dir, i) => {
      n = { t: "split", dir, sizes: [0.5, 0.5], kids: [leaf(pid(i), chat(i)), n] };
    });
    const tab: LayoutTab = { id: uuid(1), at: 1, name: null, focus: pid(0), root: n };
    expect(ok(doc(tab))).toBe(true);
  });
  it("the largest valid document stays under the byte limit", () => {
    const tabs = Array.from({ length: MAX_TABS }, (_, i) => {
      const g = group(i + 1, MAX_PANES);
      for (const k of (g.root as { kids: { c: string }[] }).kids) {
        k.c = `${k.c.slice(0, 20)}${"x".repeat(MAX_CONTENT_ID - 20)}`;
      }
      return g;
    });
    // contents repeat across tabs here: make each unique.
    tabs.forEach((g, i) =>
      (g.root as { kids: { c: string }[] }).kids.forEach((k, j) => {
        k.c = `${String(i * 10 + j).padStart(4, "0")}${k.c.slice(4)}`;
      }),
    );
    const d = doc(...tabs);
    expect(ok(d)).toBe(true);
    expect(JSON.stringify(d).length).toBeLessThan(MAX_TAB_LAYOUT_BYTES);
  });
  it("one content in two tabs (#799: a chat may be open in several groups, once in each)", () => {
    expect(ok(doc(plain(1), { ...plain(2), root: leaf(pid(2), chat(1)) }))).toBe(true);
  });
});

describe("tabLayoutSchema refuses", () => {
  it("the control: `around` makes a valid tab, so each refusal below is about its one change", () => {
    const two = [leaf(pid(1), chat(1)), leaf(pid(2), chat(2))];
    expect(ok(doc(around({ t: "split", dir: "row", sizes: [1, 1], kids: two })))).toBe(true);
    expect(ok(doc(group(1, 2, 1)))).toBe(true);
  });

  const refused: [string, unknown][] = [
    ["another version", { v: 1, tabs: [] }],
    ["no version", { tabs: [] }],
    ["an unknown key on the document", { ...doc(), extra: 1 }],
    ["an unknown key on a tab", doc({ ...plain(1), extra: 1 } as LayoutTab)],
    [
      "an unknown key on a leaf",
      doc({ ...plain(1), root: { ...leaf(pid(1), chat(1)), x: 1 } } as unknown as LayoutTab),
    ],
    [
      "an unknown key on a split",
      doc({ ...group(1, 2, 1), root: { ...group(1, 2, 1).root, x: 1 } } as unknown as LayoutTab),
    ],
    ["more than 12 tabs", doc(...Array.from({ length: MAX_TABS + 1 }, (_, i) => plain(i + 1)))],
    ["a duplicate tab id", doc(plain(1), { ...plain(2), id: uuid(1) })],
    ["a tab id that is not a uuid", doc({ ...plain(1), id: "tab-1" })],
    ["more than 8 panes", doc(group(1, MAX_PANES + 1))],
    [
      "more than 8 panes over nested splits",
      (() => {
        const g = group(1, 5, 1);
        const kids = (g.root as { kids: PaneNode[] }).kids;
        const nested = [50, 51, 52, 53, 54].map((n) => leaf(pid(n), chat(n)));
        kids[1] = { t: "split", dir: "col", sizes: [1, 1, 1, 1, 1], kids: nested };
        return doc(g);
      })(),
    ],
    [
      "a duplicate pane id in one tab",
      doc(
        around({
          t: "split",
          dir: "row",
          sizes: [1, 1],
          kids: [leaf(pid(1), chat(1)), leaf(pid(1), chat(2))],
        }),
      ),
    ],
    [
      "a duplicate pane id across tabs",
      doc(plain(1), { ...plain(2), focus: pid(1), root: leaf(pid(1), chat(2)) }),
    ],
    [
      "a pane id that is too short",
      doc({ ...plain(1), focus: "short", root: leaf("short", chat(1)) }),
    ],
    [
      "a pane id that is too long",
      doc({ ...plain(1), focus: "a".repeat(37), root: leaf("a".repeat(37), chat(1)) }),
    ],
    [
      "a pane id with a bad character",
      doc({ ...plain(1), focus: "bad id!!!!", root: leaf("bad id!!!!", chat(1)) }),
    ],
    [
      "a split of one child",
      doc(around({ t: "split", dir: "row", sizes: [1], kids: [leaf(pid(1), chat(1))] })),
    ],
    [
      "sizes fewer than children",
      doc({ ...group(1, 3, 1), root: { ...group(1, 3, 1).root, sizes: [0.5, 0.5] } } as LayoutTab),
    ],
    [
      "sizes more than children",
      doc({
        ...group(1, 2, 1),
        root: { ...group(1, 2, 1).root, sizes: [0.3, 0.3, 0.4] },
      } as LayoutTab),
    ],
    [
      "a size of zero",
      doc({ ...group(1, 2, 1), root: { ...group(1, 2, 1).root, sizes: [1, 0] } } as LayoutTab),
    ],
    [
      "a negative size",
      doc({ ...group(1, 2, 1), root: { ...group(1, 2, 1).root, sizes: [1, -1] } } as LayoutTab),
    ],
    [
      "a size that is not finite",
      doc({
        ...group(1, 2, 1),
        root: { ...group(1, 2, 1).root, sizes: [1, Infinity] },
      } as LayoutTab),
    ],
    [
      "a size that is not a number",
      doc({
        ...group(1, 2, 1),
        root: { ...group(1, 2, 1).root, sizes: [1, "1"] },
      } as unknown as LayoutTab),
    ],
    [
      "a child split of its parent's direction",
      doc(
        around({
          t: "split",
          dir: "row",
          sizes: [1, 1],
          kids: [
            leaf(pid(1), chat(1)),
            {
              t: "split",
              dir: "row",
              sizes: [1, 1],
              kids: [leaf(pid(2), chat(2)), leaf(pid(3), chat(3))],
            },
          ],
        }),
      ),
    ],
    [
      "a direction that is not row or col",
      doc({
        ...group(1, 2, 1),
        root: { ...group(1, 2, 1).root, dir: "diag" },
      } as unknown as LayoutTab),
    ],
    [
      "a content in two panes of one tab",
      doc(
        around({
          t: "split",
          dir: "row",
          sizes: [1, 1],
          kids: [leaf(pid(1), chat(1)), leaf(pid(2), chat(1))],
        }),
      ),
    ],
    [
      "a content id of 1025 characters",
      doc({ ...plain(1), root: leaf(pid(1), "c".repeat(MAX_CONTENT_ID + 1)) }),
    ],
    ["an empty content id", doc({ ...plain(1), root: leaf(pid(1), "") })],
    ["a focus that is not a pane of the tab", doc({ ...plain(1), focus: pid(2) })],
    ["a focus that is a pane of another tab", doc(plain(1), { ...plain(2), focus: pid(1) })],
    ["a name on a plain tab", doc({ ...plain(1), name: "Named" })],
    ["an empty plain tab", doc({ ...plain(1), root: leaf(pid(1), null) })],
    ["a name of 41 characters", doc({ ...group(1, 2), name: "n".repeat(MAX_GROUP_NAME + 1) })],
    ["an empty name", doc({ ...group(1, 2), name: "" })],
    ["a name with spaces around it", doc({ ...group(1, 2), name: " Group " })],
    ["a missing name", doc((({ name: _n, ...rest }) => rest)(group(1, 2)) as unknown as LayoutTab)],
    ["a negative time", doc({ ...plain(1), at: -1 })],
    ["a time that is not finite", doc({ ...plain(1), at: Infinity })],
    [
      "a root that is neither leaf nor split",
      doc({ ...plain(1), root: { t: "tab" } } as unknown as LayoutTab),
    ],
    [
      "a tree nested deeper than 8 panes allow",
      (() => {
        let n: PaneNode = leaf(pid(0), chat(0));
        for (let i = 0; i < 40; i++) {
          n = {
            t: "split",
            dir: i % 2 ? "row" : "col",
            sizes: [1, 1],
            kids: [leaf(pid(i + 1), chat(i + 1)), n],
          };
        }
        return doc({ id: uuid(1), at: 1, name: null, focus: pid(0), root: n });
      })(),
    ],
    ["a string", "layout"],
    ["null", null],
  ];
  it.each(refused)("%s", (_name, d) => {
    expect(ok(d)).toBe(false);
  });

  it("does not throw on a hostile deep document", () => {
    let n: unknown = { t: "leaf", id: pid(0), c: null };
    for (let i = 0; i < 20_000; i++) n = { t: "split", dir: "row", kids: [n, n], sizes: [1, 1] };
    // Not shared: one pointer, so no memory blow-up; the depth cap stops the parser.
    expect(() =>
      tabLayoutSchema.safeParse({
        v: 2,
        tabs: [{ id: uuid(1), at: 1, name: null, focus: pid(0), root: n }],
      }),
    ).not.toThrow();
  });
});

describe("wire shapes", () => {
  it("the PUT body is the layout under `layout`, and nothing else", () => {
    expect(tabLayoutPutSchema.safeParse({ layout: doc(plain(1)) }).success).toBe(true);
    expect(tabLayoutPutSchema.safeParse({ layout: doc(), rev: 3 }).success).toBe(false);
    expect(tabLayoutPutSchema.safeParse({ layout: doc(), userId: "x" }).success).toBe(false);
    expect(tabLayoutPutSchema.safeParse({}).success).toBe(false);
  });
  it("the answer is rev 0 with nothing, or a rev with the document", () => {
    expect(tabLayoutDtoSchema.safeParse({ rev: 0, updatedAt: null, layout: null }).success).toBe(
      true,
    );
    expect(
      tabLayoutDtoSchema.safeParse({
        rev: 2,
        updatedAt: "2026-12-16T10:00:00.000Z",
        layout: doc(plain(1)),
      }).success,
    ).toBe(true);
    expect(tabLayoutDtoSchema.safeParse({ rev: -1, updatedAt: null, layout: null }).success).toBe(
      false,
    );
    expect(tabLayoutDtoSchema.safeParse({ rev: 1.5, updatedAt: null, layout: null }).success).toBe(
      false,
    );
  });
});

describe("what is accepted can be stored and is bounded", () => {
  const withContent = (c: string) => doc({ ...plain(1), root: leaf(pid(1), c) });
  const withName = (name: string) => doc({ ...group(1, 2, 1), name });
  const bad = [
    ["NUL", "a\u0000b"],
    ["a lone high surrogate", "a\ud800b"],
    ["a lone low surrogate", "a\udc00b"],
    ["a newline", "a\nb"],
    ["a tab", "a\tb"],
    ["DEL", "a\u007fb"],
    ["a C1 control", "a\u0085b"],
  ] as const;

  it.each(bad)("a content id with %s is refused", (_n, s) => {
    expect(ok(withContent(s))).toBe(false);
  });
  it.each(bad)("a group name with %s is refused", (_n, s) => {
    expect(ok(withName(s))).toBe(false);
  });
  it("control characters in the fixed-shape strings are refused too", () => {
    expect(ok(doc({ ...plain(1), id: `${uuid(1)}\n` }))).toBe(false);
    expect(
      ok(doc({ ...plain(1), focus: "pane_000\u0000", root: leaf("pane_000\u0000", chat(1)) })),
    ).toBe(false);
    expect(ok(doc({ ...plain(1), focus: "pane_000\n", root: leaf("pane_000\n", chat(1)) }))).toBe(
      false,
    );
  });
  it("well-formed non-ASCII text is fine (emoji pair, accents)", () => {
    expect(ok(withContent("file:x:café/😀.ts"))).toBe(true);
  });

  it("tab ids are lowercase and not nil", () => {
    expect(ok(doc({ ...plain(1), id: uuid(1).replace("0b0e5f6e", "0B0E5F6E") }))).toBe(false);
    expect(ok(doc({ ...plain(1), id: "00000000-0000-0000-0000-000000000000" }))).toBe(false);
  });
  it("sizes stay in a range where sums stay sane", () => {
    const sized = (sizes: number[]) =>
      doc({ ...group(1, 2, 1), root: { ...group(1, 2, 1).root, sizes } } as LayoutTab);
    expect(ok(sized([1e308, 1e308]))).toBe(false);
    expect(ok(sized([5e-324, 1]))).toBe(false);
    expect(ok(sized([1e-7, 1]))).toBe(false);
    expect(ok(sized([1e6, 1e-6]))).toBe(true);
    expect(ok(sized([0.0001, 0.9999]))).toBe(true);
  });
  it("a time beyond the safe integers is refused", () => {
    expect(ok(doc({ ...plain(1), at: Number.MAX_SAFE_INTEGER }))).toBe(true);
    expect(ok(doc({ ...plain(1), at: 1e300 }))).toBe(false);
  });

  /** 12 tabs of 8 panes, every content 1 024 characters of 3-byte text, names at 40. */
  const maximal = (ch: string): TabLayout =>
    doc(
      ...Array.from({ length: MAX_TABS }, (_, i) => {
        const g = group(i + 1, MAX_PANES, (i + 1) * 10);
        g.name = ch.repeat(MAX_GROUP_NAME);
        (g.root as { kids: { c: string }[] }).kids.forEach((k, j) => {
          k.c = `${String(i * 10 + j).padStart(4, "0")}${ch.repeat(MAX_CONTENT_ID - 4)}`;
        });
        return g;
      }),
    );
  it("the largest document of 3-byte text is accepted and under the byte limit", () => {
    const d = maximal("€");
    expect(ok(d)).toBe(true);
    const bytes = new TextEncoder().encode(JSON.stringify(d)).length;
    expect(bytes).toBeGreaterThan(290_000);
    expect(bytes).toBeLessThan(MAX_TAB_LAYOUT_BYTES);
  });
  it("4-byte text cannot get past the limit either: `max` counts UTF-16 units", () => {
    const d = maximal("€");
    for (const t of d.tabs) {
      for (const k of (t.root as { kids: { c: string }[] }).kids) {
        k.c = `${k.c.slice(0, 4)}${"😀".repeat(510)}`;
      }
    }
    expect(ok(d)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(d)).length).toBeLessThan(MAX_TAB_LAYOUT_BYTES);
  });
});
