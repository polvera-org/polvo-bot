// The plugin's errors are typed: a code to branch on, the same message as before.
import { CodedError } from "@polvo/base";
import { describe, expect, it } from "vitest";

import { ClientError, ResearchError } from "../src/index.js";
import { BlockedUrlError, assertPublicUrl } from "../src/clients/guard.js";
import { validateEnrichment } from "../src/stages/enrich.js";
import { canonicalUrl } from "../src/text/urls.js";
import { parseFeedXml } from "../src/text/xml.js";

const thrownBy = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return null;
};

describe("ResearchError", () => {
  it("a model reply that is not the JSON asked for is bad_answer, worded for the model", () => {
    const err = thrownBy(() => validateEnrichment({ items: [] }, 2, []));
    expect(err).toBeInstanceOf(ResearchError);
    expect(err).toBeInstanceOf(CodedError);
    expect([(err as ResearchError).name, (err as ResearchError).code]).toEqual([
      "ResearchError",
      "bad_answer",
    ]);
    expect((err as Error).message).toBe("expected 2 items, got 0");
  });

  it("documents and URLs this plugin does not handle are unsupported", () => {
    const feed = thrownBy(() => parseFeedXml("<html></html>")) as ResearchError;
    expect([feed.code, feed.message]).toEqual(["unsupported", "not an RSS or Atom document"]);
    const scheme = thrownBy(() => canonicalUrl("ftp://example.com/a")) as ResearchError;
    expect([scheme.code, scheme.message]).toEqual(["unsupported", "unsupported URL scheme: ftp:"]);
  });

  it("ClientError and BlockedUrlError keep their names and fields, with a code and cause", async () => {
    const cause = new Error("socket hang up");
    const client = new ClientError("openrouter: socket hang up", { billed: "unknown", cause });
    expect(client).toBeInstanceOf(ResearchError);
    expect([client.name, client.code, client.billed, client.costMicrousd]).toEqual([
      "ClientError",
      "client",
      "unknown",
      null,
    ]);
    expect(client.cause).toBe(cause);
    expect(new ClientError("x", { billed: "no" }).cause).toBeUndefined();

    const blocked = await assertPublicUrl("http://127.0.0.1/").then(
      () => null,
      (e: unknown) => e,
    );
    expect(blocked).toBeInstanceOf(BlockedUrlError);
    expect([(blocked as BlockedUrlError).name, (blocked as BlockedUrlError).code]).toEqual([
      "BlockedUrlError",
      "blocked_url",
    ]);
  });
});
