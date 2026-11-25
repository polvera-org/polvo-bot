// The plugin's refusals are typed: a code to branch on, the same message as before, and the
// failure they wrap as their cause.
import { CodedError } from "@polvo/base";
import { describe, expect, it } from "vitest";

import { CursorError, checkMcpServer, checkToolNames } from "../src/index.js";
import { ChatStoreError } from "../src/files.js";
import { PathUncheckedError, refuseConfigDirExec } from "../src/permissions.js";

const thrownBy = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return null;
};

describe("CursorError", () => {
  it("a tool name that could reach a rule is bad_name", () => {
    const err = thrownBy(() => checkToolNames(["page_publish", "x*"]));
    expect(err).toBeInstanceOf(CursorError);
    expect(err).toBeInstanceOf(CodedError);
    expect([(err as CursorError).name, (err as CursorError).code]).toEqual([
      "CursorError",
      "bad_name",
    ]);
    expect((err as Error).message).toMatch(/refusing app tool name "x\*"/);
    const server = thrownBy(() =>
      checkMcpServer({ name: "other", url: "http://127.0.0.1:1/", tools: [] } as never),
    );
    expect((server as CursorError).code).toBe("bad_name");
  });

  it("ChatStoreError and PathUncheckedError keep their names and fields, with a code and cause", () => {
    const cause = new Error("EACCES");
    const store = new ChatStoreError("/state/cursor/abc", cause);
    expect(store).toBeInstanceOf(CursorError);
    expect([store.name, store.code, store.configDir]).toEqual([
      "ChatStoreError",
      "chat_store",
      "/state/cursor/abc",
    ]);
    expect(store.cause).toBe(cause);
    expect(store.message).toBe(
      "the folder Cursor keeps its chats in could not be prepared (EACCES)",
    );

    const unchecked = new PathUncheckedError("/h/.cursor/mcp.json", "EACCES", { cause });
    expect(unchecked).toBeInstanceOf(CursorError);
    expect([unchecked.name, unchecked.code, unchecked.path, unchecked.why]).toEqual([
      "PathUncheckedError",
      "path_unchecked",
      "/h/.cursor/mcp.json",
      "EACCES",
    ]);
    expect(unchecked.message).toBe("could not check /h/.cursor/mcp.json (EACCES)");
    expect(unchecked.cause).toBe(cause);
  });

  it("a config dir that cannot be checked fails closed as path_unchecked, carrying the check's error", async () => {
    // A NUL in the path: lstat answers neither "there" nor "no such file", so it cannot be checked.
    const err = await refuseConfigDirExec("/tmp/\0bad").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(CursorError);
    expect((err as CursorError).code).toBe("path_unchecked");
    expect((err as Error).cause).toBeInstanceOf(PathUncheckedError);
  });
});
