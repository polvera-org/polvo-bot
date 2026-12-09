// A failure's reason as the owner reads it (#232): the message, redacted, without the error's
// class name. The intake's "That could not be started" answer and the push and folder lines use it.
import { describe, expect, it } from "vitest";

import { EngineError, REDACTED, createSecretRedactor } from "../../src/index.js";
import { plainReason } from "../../src/sessions/errors.js";

describe("plainReason", () => {
  const r = createSecretRedactor({ secrets: ["fake-reason-secret"] });

  it("gives an error's message without its class name, redacted", () => {
    expect(plainReason(new EngineError("refused", "push to fake-reason-secret failed"), r)).toBe(
      `push to ${REDACTED} failed`,
    );
    expect(plainReason(new TypeError("bad fake-reason-secret"), r)).toBe(`bad ${REDACTED}`);
  });

  it("describes a thrown non-error as it is, redacted", () => {
    expect(plainReason("gone: fake-reason-secret", r)).toBe(`gone: ${REDACTED}`);
    expect(plainReason({ detail: "fake-reason-secret" }, r)).toBe(`{"detail":"${REDACTED}"}`);
  });
});
