// A chat's change to one file: its content id and its address (multiplexing blueprint 2.1, step
// 13), and the patch it draws with line numbers.
import { describe, expect, it } from "vitest";

import { contentOfPath, urlOfContent } from "../src/layout/panes/address";
import {
  changeContentId,
  changeUrl,
  DEFAULT_FOLDER,
  isChangeContentId,
  parseChangeContentId,
  parseChangeUrl,
} from "../src/routes/folders/changeUrls";
import { patchHunks } from "../src/routes/folders/patchHunks";

const THREAD = "11111111-2222-4333-8444-555555555555";
const FOLDER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("change ids and URLs", () => {
  it("builds the id and the URL, and reads both back", () => {
    const ref = { threadId: THREAD, folder: FOLDER, path: "src/lib/date.test.ts" };
    expect(changeContentId(ref)).toBe(`change:${THREAD}:${FOLDER}:src/lib/date.test.ts`);
    expect(changeUrl(ref)).toBe(`/folders/chat/${THREAD}/changes/${FOLDER}/src/lib/date.test.ts`);
    expect(parseChangeContentId(changeContentId(ref))).toEqual(ref);
    expect(parseChangeUrl(changeUrl(ref))).toEqual(ref);
  });

  it("names the chat's default folder with a dash", () => {
    const ref = { threadId: THREAD, folder: DEFAULT_FOLDER, path: "a.md" };
    expect(changeContentId(ref)).toBe(`change:${THREAD}:-:a.md`);
    expect(changeUrl(ref)).toBe(`/folders/chat/${THREAD}/changes/-/a.md`);
    expect(parseChangeUrl(changeUrl(ref))).toEqual(ref);
  });

  it("keeps odd characters in a path: a colon, a space, a percent, a dot at the start", () => {
    const ref = { threadId: THREAD, folder: "-", path: ".github/a b:c%d#e.yml" };
    expect(parseChangeContentId(changeContentId(ref))).toEqual(ref);
    expect(parseChangeUrl(changeUrl(ref))).toEqual(ref);
  });

  it.each([
    ["a chat", THREAD],
    ["a folder file", `file:${FOLDER}:a.md`],
    ["a bad thread id", "change:nope:-:a.md"],
    ["a bad folder", `change:${THREAD}:somewhere:a.md`],
    ["no path", `change:${THREAD}:-:`],
    ["no folder", `change:${THREAD}`],
  ])("%s is not a change id", (_name, id) => {
    expect(isChangeContentId(id)).toBe(false);
  });

  it.each([
    "/folders/chat/x/changes/-/a.md",
    `/folders/chat/${THREAD}/changes/-`,
    `/folders/chat/${THREAD}/changes/-/`,
    `/folders/chat/${THREAD}/changes/nope/a.md`,
    `/folders/chat/${THREAD}/changes/-/../a.md`,
    `/folders/chat/${THREAD}/changes/-/%2e%2e/a.md`,
    `/folders/chat/${THREAD}/changes/-/a//b.md`,
    `/folders/chat/${THREAD}/${THREAD}`,
    `/folders/${FOLDER}/a.md`,
  ])("%s is not a change address", (path) => {
    expect(parseChangeUrl(path)).toBeNull();
  });
});

describe("a change as a pane's content", () => {
  it("is what a pane address names, and what it opens to", () => {
    const ref = { threadId: THREAD, folder: FOLDER, path: "docs/notes.v2.md" };
    const url = changeUrl(ref);
    expect(contentOfPath(url)).toBe(changeContentId(ref));
    expect(urlOfContent(changeContentId(ref))).toBe(url);
  });

  it("is not a chat's sent file", () => {
    expect(contentOfPath(`/folders/chat/${THREAD}/${FOLDER}`)).toBeNull();
  });
});

describe("a patch with line numbers", () => {
  const patch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -10,4 +10,5 @@ export function f() {",
    " keep",
    "-old",
    "+new",
    "+more",
    " tail",
    "@@ -40 +41,0 @@",
    "-gone",
    "\\ No newline at end of file",
    "",
  ].join("\n");

  it("numbers each line from its hunk's start, one block per hunk", () => {
    expect(patchHunks(patch)).toEqual([
      [
        { kind: "same", text: "keep", oldNo: 10, newNo: 10 },
        { kind: "removed", text: "old", oldNo: 11 },
        { kind: "added", text: "new", newNo: 11 },
        { kind: "added", text: "more", newNo: 12 },
        { kind: "same", text: "tail", oldNo: 12, newNo: 13 },
      ],
      [{ kind: "removed", text: "gone", oldNo: 40 }],
    ]);
  });

  it("keeps a blank context line and a line that starts like a header", () => {
    expect(patchHunks("@@ -1,2 +1,3 @@\n\n+--- x\n z\n")).toEqual([
      [
        { kind: "same", text: "", oldNo: 1, newNo: 1 },
        { kind: "added", text: "--- x", newNo: 2 },
        { kind: "same", text: "z", oldNo: 2, newNo: 3 },
      ],
    ]);
  });

  it("has no blocks for an empty patch or one with no hunk", () => {
    expect(patchHunks("")).toEqual([]);
    expect(patchHunks("Binary files a/x and b/x differ\n")).toEqual([]);
  });
});
