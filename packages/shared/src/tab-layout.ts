import { z } from "zod";

/**
 * The layout of open tabs and panes, per user and space (`docs/plans/multiplexing-blueprint.md`,
 * section 2.2). A tab is a tree of panes: a plain tab is one leaf, a group is a split. The document
 * is stored whole on the server (`tab_layouts`, last write wins). The server validates it and
 * never repairs it: a document that breaks an invariant is refused.
 */

/** v1 was the flat list of tab ids in `localStorage`. */
export const TAB_LAYOUT_VERSION = 2;
export const MAX_TABS = 12;
export const MAX_PANES = 8;
export const MAX_GROUP_NAME = 40;
export const MAX_CONTENT_ID = 1024;
/**
 * Size of the stored document as JSON text, in UTF-8 bytes. The count bounds do not bound bytes
 * alone: 12 tabs of 8 panes with 1 024-character content ids are about 105 000 bytes in ASCII
 * but about 301 000 with 3-byte characters. The limit (320 KiB) clears that worst case, and
 * no document the schema accepts can exceed it (`max` counts UTF-16 units and a unit weighs at
 * most 3 bytes in UTF-8), so the schema needs no byte check of its own. The repository still
 * refuses a larger document before writing (a `RangeError`), for callers that skip the schema.
 * Step 4: give the PUT route a `bodyLimit` of about this plus the `{ "layout": … }` wrapper
 * (the app default is 1 MiB), and map a `RangeError` from `putTabLayout` to 400.
 */
export const MAX_TAB_LAYOUT_BYTES = 327_680;

/** `row`: side by side. `col`: one above the other. */
export type PaneDir = "row" | "col";

export interface PaneLeaf {
  t: "leaf";
  /** Unique in the document. 8 to 36 characters of [A-Za-z0-9_-]. */
  id: string;
  /** A content id, or null for an empty pane. */
  c: string | null;
}

export interface PaneSplit {
  t: "split";
  dir: PaneDir;
  /** 2 to 8 children. Never a split of the same `dir` as its parent. */
  kids: PaneNode[];
  /** One positive weight per child. */
  sizes: number[];
}

export type PaneNode = PaneLeaf | PaneSplit;

export interface LayoutTab {
  /** A uuid made in the browser. Stable while the tab lives. */
  id: string;
  /** When it was last on stage (ms). */
  at: number;
  root: PaneNode;
  /** The pane to show active when the tab is selected. Always a leaf of `root`. */
  focus: string;
  /** A name the owner typed; null for the automatic one. Null on a plain tab. */
  name: string | null;
}

export interface TabLayout {
  v: 2;
  /** Strip order. */
  tabs: LayoutTab[];
}

/**
 * Every string in the document goes through here: no control characters (NUL, newline, DEL, the
 * C1 range) and no lone surrogate. Postgres refuses `\u0000` and ill-formed text in `jsonb` that
 * SQLite stores, so what the schema accepts has to be storable on both.
 */
const CLEAN = /^[^\p{Cc}\p{Cs}]*$/u;
const clean = (s: string) => CLEAN.test(s);
const text = (min: number, max: number) =>
  z.string().min(min).max(max).refine(clean, "control or ill-formed characters");

/** Lowercase, as `crypto.randomUUID()` writes it (ids differing in case would be two ids), not nil. */
const uuidSchema = z
  .uuid()
  .refine(
    (s) => s === s.toLowerCase() && s !== "00000000-0000-0000-0000-000000000000",
    "not a v4-style lowercase uuid",
  );

/**
 * Sizes are weights, not fractions: the client writes them summing to 1 with 4 decimals, but the
 * server only keeps them finite and in a range where sums and ratios stay exact enough.
 * Step 2's `normaliseLayout` must still guard sums (a document may hold [1e6, 1e-6]).
 */
const SIZE_MIN = 1e-6;
const SIZE_MAX = 1e6;

const paneIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,36}$/);

const leafSchema = z
  .object({
    t: z.literal("leaf"),
    id: paneIdSchema,
    c: text(1, MAX_CONTENT_ID).nullable(),
  })
  .strict();

/**
 * The tree, written out to a fixed depth. A split has 2 or more children and a tree has at most
 * `MAX_PANES` leaves, so a valid tree is never deeper than `MAX_PANES - 1` splits; a document
 * nested deeper is refused without the parser recursing into it.
 */
const nodeAt = (depth: number): z.ZodType<PaneNode> =>
  depth === 0
    ? leafSchema
    : z.union([
        leafSchema,
        z
          .object({
            t: z.literal("split"),
            dir: z.enum(["row", "col"]),
            kids: z
              .array(z.lazy(() => nodeAt(depth - 1)))
              .min(2)
              .max(MAX_PANES),
            sizes: z.array(z.number().min(SIZE_MIN).max(SIZE_MAX)).min(2).max(MAX_PANES),
          })
          .strict(),
      ]);

const nodeSchema = nodeAt(MAX_PANES - 1);

/** Leaves in reading order. */
const leavesOf = (n: PaneNode): PaneLeaf[] => (n.t === "leaf" ? [n] : n.kids.flatMap(leavesOf));

/** A child split has the other direction, and a split has one size per child. */
const shapeOk = (n: PaneNode, parent: PaneDir | null): boolean =>
  n.t === "leaf" ||
  (n.dir !== parent && n.sizes.length === n.kids.length && n.kids.every((k) => shapeOk(k, n.dir)));

const layoutTabSchema = z
  .object({
    id: uuidSchema,
    at: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
    root: nodeSchema,
    focus: paneIdSchema,
    name: text(1, MAX_GROUP_NAME)
      .refine((s) => s === s.trim(), "name must be trimmed")
      .nullable(),
  })
  .strict()
  .superRefine((tab, ctx) => {
    const issue = (message: string, path: (string | number)[] = []) =>
      ctx.addIssue({ code: "custom", message, path });
    const leaves = leavesOf(tab.root);
    if (leaves.length > MAX_PANES) issue(`a tab holds at most ${MAX_PANES} panes`, ["root"]);
    if (!shapeOk(tab.root, null)) {
      issue("a split needs one size per child and a direction unlike its parent's", ["root"]);
    }
    if (!leaves.some((l) => l.id === tab.focus)) issue("focus is not a pane of the tab", ["focus"]);
    if (leaves.length === 1) {
      if (tab.name !== null) issue("a tab of one pane has no name", ["name"]);
      if (leaves[0]!.c === null) issue("a tab of one pane is never empty", ["root"]);
    }
  });

export const tabLayoutSchema = z
  .object({
    v: z.literal(TAB_LAYOUT_VERSION),
    tabs: z.array(layoutTabSchema).max(MAX_TABS),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const tabIds = new Set<string>();
    const paneIds = new Set<string>();
    doc.tabs.forEach((tab, i) => {
      // A content is open once per tab; another tab (a group) may hold it too (#799).
      const contents = new Set<string>();
      if (tabIds.has(tab.id))
        ctx.addIssue({ code: "custom", message: "duplicate tab id", path: ["tabs", i, "id"] });
      tabIds.add(tab.id);
      for (const leaf of leavesOf(tab.root)) {
        if (paneIds.has(leaf.id)) {
          ctx.addIssue({ code: "custom", message: "duplicate pane id", path: ["tabs", i, "root"] });
        }
        paneIds.add(leaf.id);
        if (leaf.c === null) continue;
        if (contents.has(leaf.c)) {
          ctx.addIssue({
            code: "custom",
            message: "a content is open once per tab",
            path: ["tabs", i, "root"],
          });
        }
        contents.add(leaf.c);
      }
    });
  });

export const tabLayoutDtoSchema = z.object({
  /** 0 when this user never saved a layout in this space. */
  rev: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  layout: tabLayoutSchema.nullable(),
});
export type TabLayoutDto = z.infer<typeof tabLayoutDtoSchema>;

export const tabLayoutPutSchema = z.object({ layout: tabLayoutSchema }).strict();
export type TabLayoutPut = z.infer<typeof tabLayoutPutSchema>;
