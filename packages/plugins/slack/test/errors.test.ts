// A failed Slack call is a CodedError whose code is Slack's own error code.
import { CodedError, isCodedError } from "@polvo/base";
import { describe, expect, it } from "vitest";

import { SlackApiError, isAuthError } from "../src/api.js";

describe("SlackApiError", () => {
  it("carries Slack's error as its code, with its fields and message as before", () => {
    const err = new SlackApiError("chat.postMessage", "missing_scope", 200, null, "chat:write");
    expect(err).toBeInstanceOf(CodedError);
    expect(isCodedError(err, "missing_scope")).toBe(true);
    expect([err.name, err.code, err.slackError, err.needed]).toEqual([
      "SlackApiError",
      "missing_scope",
      "missing_scope",
      "chat:write",
    ]);
    expect(err.message).toBe("slack chat.postMessage: missing_scope (needs chat:write)");
    expect(isAuthError(err)).toBe(true);
    expect(err.retryable).toBe(false);
  });
});
