import { describe, expect, it } from "vitest";

import { CodedError, isCodedError } from "../src/index.js";

class ThingError extends CodedError<"missing" | "busy", { id: string } | undefined> {
  constructor(code: "missing" | "busy", message: string, options: { cause?: unknown; details?: { id: string } } = {}) {
    super(code, message, options);
    this.name = "ThingError";
  }
}

describe("CodedError", () => {
  it("carries code, message, details and the native cause", () => {
    const cause = new Error("disk full");
    const err = new CodedError("io", "The file could not be written.", { cause, details: { path: "a" } });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("CodedError");
    expect(err.code).toBe("io");
    expect(err.message).toBe("The file could not be written.");
    expect(err.details).toEqual({ path: "a" });
    expect(err.cause).toBe(cause);
    expect(err.stack).toContain("The file could not be written.");
  });

  it("has no own cause and undefined details when none is given", () => {
    const err = new CodedError("x", "m");
    expect(err.details).toBeUndefined();
    expect("cause" in err).toBe(false);
  });

  it("keeps a falsy cause other than undefined", () => {
    expect(new CodedError("x", "m", { cause: null }).cause).toBeNull();
    expect(new CodedError("x", "m", { cause: 0 }).cause).toBe(0);
  });

  it("subclasses keep instanceof, their name and their code", () => {
    const err = new ThingError("busy", "Busy.", { details: { id: "t1" } });
    expect(err).toBeInstanceOf(ThingError);
    expect(err).toBeInstanceOf(CodedError);
    expect(err.name).toBe("ThingError");
    expect(err.details?.id).toBe("t1");
  });
});

describe("isCodedError", () => {
  it("matches any CodedError, or one code", () => {
    const err = new ThingError("missing", "Gone.");
    expect(isCodedError(err)).toBe(true);
    expect(isCodedError(err, "missing")).toBe(true);
    expect(isCodedError(err, "busy")).toBe(false);
    expect(isCodedError(new Error("plain"))).toBe(false);
    expect(isCodedError({ code: "missing", message: "x" }, "missing")).toBe(false);
    expect(isCodedError(null)).toBe(false);
  });
});
