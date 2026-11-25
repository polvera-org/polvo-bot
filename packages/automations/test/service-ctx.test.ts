// The shared reads of `createAutomations` (src/service/ctx.ts): a closed space reads as empty
// without a word, any other registry failure is logged.
import { KernelError, type Logger } from "@polvo/kernel";
import { describe, expect, it, vi } from "vitest";

import { isClosedSpace, lookup } from "../src/service/ctx.js";

const logger = () => {
  const warn = vi.fn();
  const log = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as unknown as Logger;
  return { log, warn };
};

const kernelFailing = (err: unknown) => () =>
  ({
    manifests: () => [],
    registry: () => {
      throw err;
    },
  }) as never;

describe("lookup", () => {
  it("a closed space has nothing registered, and that is not logged", () => {
    const { log, warn } = logger();
    const closed = new KernelError("unknown_space", 'space "s1" is not open');
    const l = lookup({ kernel: kernelFailing(closed), log }, "s1");
    expect(l.nodeType("core.manual")).toBeUndefined();
    expect(l.tool?.("anything")).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it("any other registry failure reads as empty too, and is logged with the error", () => {
    const { log, warn } = logger();
    const boom = new Error("registry broke");
    const l = lookup({ kernel: kernelFailing(boom), log }, "s1");
    expect(l.nodeType("core.manual")).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      { err: boom, spaceId: "s1" },
      "automations: registry unreadable",
    );
  });
});

describe("isClosedSpace", () => {
  it("is the kernel's unknown_space and nothing else", () => {
    expect(isClosedSpace(new KernelError("unknown_space", "x"))).toBe(true);
    expect(isClosedSpace(new KernelError("not_loaded", "x"))).toBe(false);
    expect(isClosedSpace(new Error("unknown_space"))).toBe(false);
  });
});
