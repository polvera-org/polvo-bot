// A picture the agent read is shown, not only named (#343): told apart from other reads in one
// place for every harness (`imagePathOf`), open at first, and a run of them drawn as one grid of
// thumbnails that open full size in the app's own dialog.
import type { RunEvent } from "@polvo/shared";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { UNKNOWN_AGENT } from "../src/lib/agents";
import { setActiveSpaceId } from "../src/state/activeSpace";
import { ChatEnvContext, type ChatEnv } from "../src/routes/chat/env";
import { applyRunEvent, newRunView, type RunView, type WorkStep } from "../src/routes/chat/run";
import { ToolCallRows, useOpenRows } from "../src/routes/chat/ToolCalls";
import { imagePathOf, pictureLabel, turnBlocks, type RowEntry } from "../src/routes/chat/toolRows";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const t = (s: number) => new Date(T0 + s * 1000).toISOString();
const ev = (seq: number, body: Record<string, unknown>, at = t(seq)) =>
  ({ runId: "r", seq, at, ...body }) as RunEvent;
const reduce = (events: RunEvent[]) => events.reduce(applyRunEvent, newRunView("r"));

const start = (seq: number, id: string, name: string, input: unknown, kind?: string) =>
  ev(seq, {
    type: "tool.started",
    toolCallId: id,
    name,
    origin: "harness",
    summary: name,
    input,
    ...(kind ? { kind } : {}),
  });
const finish = (seq: number, id: string, more: Record<string, unknown> = {}) =>
  ev(seq, { type: "tool.finished", toolCallId: id, name: "x", ok: true, durationMs: 300, ...more });
const read = (seq: number, id: string, path: string) => [
  start(seq, id, "Read", { file_path: path }, "read"),
  finish(seq + 1, id),
];
const say = (seq: number, id: string, text: string) => ev(seq, { type: "text.delta", messageId: id, text });
const running = ev(1, { type: "run.status", status: "running" });
const over = (seq: number) => ev(seq, { type: "run.status", status: "succeeded" });

/** Reads of `names` one after another, from seq `from`. */
function reads(from: number, names: string[]): RunEvent[] {
  return names.flatMap((n, i) => read(from + i * 2, n, `/w/shots/${n}`));
}

/** Where a screenshot an agent takes in its checkout lands: three lines of ids on a phone. */
const CHECKOUT_SHOT =
  "/var/lib/polvo/checkouts/3c314fae471f49d38706c36ab5d88a02/ab732d34-5c0f-43fe-b6cf-a2d3e143c503/.polvo/scratch/google.png";

const stepOf = (events: RunEvent[]): WorkStep => reduce([running, ...events]).steps[0]!;

/** A list of rows: a step's id, a fold's ids in brackets, a grid's in braces. */
const shape = (rows: RowEntry[]) =>
  rows.map((r) =>
    r.kind === "fold"
      ? `[${r.steps.map((s) => s.step.id).join(",")}]`
      : r.kind === "images"
        ? `{${r.steps.map((s) => s.step.id).join(",")}}`
        : r.step.id,
  );
const blocksOf = (view: RunView) =>
  turnBlocks(view).map((b) => (b.kind === "rows" ? shape(b.rows) : "words"));

const env: ChatEnv = {
  threadId: "00000000-0000-4000-8000-0000000000f2",
  agent: UNKNOWN_AGENT,
  asker: null,
  lookOf: () => UNKNOWN_AGENT,
  session: null,
  workspaceName: "polvo-bot",
  readOnly: false,
  say: null,
};

function Rows({ view }: { view: RunView }) {
  const open = useOpenRows();
  return (
    <ChatEnvContext.Provider value={env}>
      {turnBlocks(view).map((b) =>
        b.kind === "rows" ? <ToolCallRows key={b.id} rows={b.rows} open={open} /> : null,
      )}
    </ChatEnvContext.Provider>
  );
}

afterEach(() => setActiveSpaceId(null));

describe("which reads are pictures", () => {
  it("knows a picture read by every harness's shape of it", () => {
    // Claude Code (cli and ACP): Read, `file_path`.
    expect(imagePathOf(stepOf(read(2, "a", "/w/shots/home.png")))).toBe("/w/shots/home.png");
    // pi: read, `path`.
    expect(imagePathOf(stepOf([start(2, "a", "read", { path: "shots/home.jpg" }, "read")]))).toBe("shots/home.jpg");
    // Codex, crabagent, Antigravity over ACP: kind read, the location as `file_path`.
    expect(imagePathOf(stepOf([start(2, "a", "read", { file_path: "/w/a.webp" }, "read")]))).toBe("/w/a.webp");
    // Cursor: Read, `path`; a run stored before kinds: kind from the name.
    expect(imagePathOf(stepOf([start(2, "a", "Read", { path: "/w/logo.SVG" })]))).toBe("/w/logo.SVG");
  });

  it("leaves out a read of anything else, and a picture written, searched for or run", () => {
    expect(imagePathOf(stepOf(read(2, "a", "src/a.ts")))).toBeNull();
    expect(imagePathOf(stepOf(read(2, "a", "photo.heic")))).toBeNull();
    expect(imagePathOf(stepOf([start(2, "a", "Write", { file_path: "a.png" }, "edit")]))).toBeNull();
    expect(imagePathOf(stepOf([start(2, "a", "Glob", { path: "a.png" }, "search")]))).toBeNull();
    expect(imagePathOf(stepOf([start(2, "a", "Bash", { command: "open a.png" }, "terminal")]))).toBeNull();
  });
});

describe("a picture's label (#376)", () => {
  it("names a picture by its file name when its path is absolute: no server folders", () => {
    expect(pictureLabel(CHECKOUT_SHOT)).toBe("google.png");
    expect(pictureLabel("/w/shots/home.png")).toBe("home.png");
    expect(pictureLabel("~/shots/home.png")).toBe("home.png");
    expect(pictureLabel("C:\\Users\\a\\shot.png")).toBe("shot.png");
    expect(pictureLabel("\\\\box\\share\\shot.png")).toBe("shot.png");
  });

  it("keeps a path relative to the run's folder as written, without a leading ./", () => {
    expect(pictureLabel("shots/home.jpg")).toBe("shots/home.jpg");
    expect(pictureLabel("./shots/home.jpg")).toBe("shots/home.jpg");
    expect(pictureLabel("home.jpg")).toBe("home.jpg");
  });

  it("names it by its file name when a relative path climbs out of the run's folder", () => {
    expect(pictureLabel("../../other/shot.png")).toBe("shot.png");
    expect(pictureLabel("shots/../../x/shot.png")).toBe("shot.png");
  });
});

describe("pictures in a turn", () => {
  it("draws a run of picture reads as one grid", () => {
    expect(blocksOf(reduce([running, ...reads(2, ["a.png", "b.png", "c.png"]), over(9)]))).toEqual([
      ["{a.png,b.png,c.png}"],
    ]);
  });

  it("keeps the order with other calls around them, and words between two runs make two grids", () => {
    const view = reduce([
      running,
      ...read(2, "x", "src/x.ts"),
      ...reads(4, ["a.png", "b.png"]),
      ...read(8, "y", "src/y.ts"),
      ...reads(10, ["c.png"]),
      say(12, "m", "And the phone."),
      ...reads(13, ["d.png"]),
      over(15),
    ]);
    expect(blocksOf(view)).toEqual([["x", "{a.png,b.png}", "y", "{c.png}"], "words", ["{d.png}"]]);
  });

  it("never folds a picture away: the other calls fold around the grid", () => {
    const view = reduce([
      running,
      ...reads(2, ["a.png", "b.png", "c.png", "d.png", "e.png"]),
      ...["p", "q", "r", "s"].flatMap((id, i) => read(12 + i * 2, id, `src/${id}.ts`)),
      over(20),
    ]);
    expect(blocksOf(view)).toEqual([["{a.png,b.png,c.png,d.png,e.png}", "[p,q,r,s]"]]);
  });

  it("shows a picture read only once it worked: running and failed reads stay rows", () => {
    const live = reduce([running, ...reads(2, ["a.png"]), start(4, "b.png", "Read", { file_path: "/w/b.png" }, "read")]);
    expect(blocksOf(live)).toEqual([["{a.png}", "b.png"]]);
    const failed = reduce([
      running,
      start(2, "a.png", "Read", { file_path: "/w/a.png" }, "read"),
      finish(3, "a.png", { ok: false, error: "File does not exist." }),
      over(4),
    ]);
    expect(blocksOf(failed)).toEqual([["a.png"]]);
  });

  it("names the run in each grid, for the picture's address", () => {
    const [block] = turnBlocks(reduce([running, ...reads(2, ["a.png"])]));
    expect(block).toMatchObject({ kind: "rows", rows: [{ kind: "images", runId: "r" }] });
  });
});

describe("drawing them", () => {
  it("shows one picture open at first, from the run's folder, with its name and time under it", async () => {
    setActiveSpaceId("00000000-0000-4000-8000-00000000000a");
    const u = userEvent.setup();
    render(<Rows view={reduce([running, ...read(2, "a", "/w/shots/home.png"), over(4)])} />);
    const row = screen.getByTestId("tool-images");
    const head = within(row).getAllByRole("button")[0]!;
    expect(head).toHaveAttribute("aria-expanded", "true");
    // Said as done, like the grid: it looked at it.
    expect(head).toHaveTextContent(/^Looked at home\.png/);
    const img = within(row).getByRole("img");
    expect(img.getAttribute("src")).toBe(
      "/api/runs/r/image?path=%2Fw%2Fshots%2Fhome.png&space=00000000-0000-4000-8000-00000000000a",
    );
    const facts = within(row).getByTestId("tool-facts");
    expect(facts.textContent).toBe("home.png·0.3s·Read");
    // The full path on hover, as the grid's names.
    expect(within(facts).getByText("home.png")).toHaveAttribute("title", "/w/shots/home.png");
    // Closed by a tap like any row.
    await u.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(within(row).queryByRole("img")).toBeNull();
  });

  it("names a picture from a checkout by its file name, not the server's folders (#376)", async () => {
    const u = userEvent.setup();
    render(<Rows view={reduce([running, ...read(2, "a", CHECKOUT_SHOT), over(4)])} />);
    const row = screen.getByTestId("tool-images");
    expect(row).not.toHaveTextContent("/var/lib");
    expect(row).not.toHaveTextContent("checkouts");
    const facts = within(row).getByTestId("tool-facts");
    expect(facts.textContent).toBe("google.png·0.3s·Read");
    expect(within(facts).getByText("google.png")).toHaveAttribute("title", CHECKOUT_SHOT);
    // Opened full size: the same name under it.
    await u.click(within(row).getByRole("button", { name: "Open picture: google.png" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toHaveTextContent("/var/lib");
    expect(within(within(dialog).getByTestId("tool-facts")).getByText("google.png")).toHaveAttribute(
      "title",
      CHECKOUT_SHOT,
    );
  });

  it("shows a path relative to the run's folder as written", () => {
    render(<Rows view={reduce([running, ...read(2, "a", "shots/home.jpg"), over(4)])} />);
    const facts = within(screen.getByTestId("tool-images")).getByTestId("tool-facts");
    expect(within(facts).getByText("shots/home.jpg")).toHaveAttribute("title", "shots/home.jpg");
  });

  it("shows a run of pictures as a grid of thumbnails; one opens full size in a dialog", async () => {
    const u = userEvent.setup();
    const names = ["a.png", "b.png", "c.png", "d.png", "e.png"];
    render(<Rows view={reduce([running, ...reads(2, names), over(20)])} />);
    const row = screen.getByTestId("tool-images");
    expect(within(row).getAllByRole("button")[0]).toHaveTextContent("Looked at 5 pictures");
    const grid = within(row).getByRole("list");
    expect(within(grid).getAllByRole("listitem")).toHaveLength(5);
    expect(within(grid).getAllByRole("img").map((i) => i.getAttribute("alt"))).toEqual(names);

    await u.click(within(grid).getByRole("button", { name: "Open picture: c.png" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("c.png");
    expect(within(dialog).getByRole("img")).toHaveAttribute("src", expect.stringContaining("path=%2Fw%2Fshots%2Fc.png"));
    expect(within(within(dialog).getByTestId("tool-facts")).getByText("c.png")).toHaveAttribute(
      "title",
      "/w/shots/c.png",
    );
    expect(dialog).not.toHaveTextContent("/w/shots");
    // Facts wrap after their dot, never before it: no line starts with "·".
    const facts = within(dialog).getByTestId("tool-facts");
    for (const item of facts.children) expect(item.textContent?.trim().startsWith("·"), item.textContent ?? "").toBe(false);
  });

  it("says so in words when a picture cannot be shown, and keeps its name", () => {
    render(<Rows view={reduce([running, ...read(2, "a", "/w/shots/gone.png"), over(4)])} />);
    const row = screen.getByTestId("tool-images");
    fireEvent.error(within(row).getByRole("img"));
    expect(within(row).queryByRole("img")).toBeNull();
    expect(row).toHaveTextContent("Couldn't show this picture");
    expect(within(row).getByTestId("tool-facts")).toHaveTextContent(/^gone\.png/);
    expect(within(row).getByText("gone.png")).toHaveAttribute("title", "/w/shots/gone.png");
  });
});
