// The guard's normal-form check (apps/api/src/http/guard.ts). An encoded `/` is only let through
// where a route's last segment is an opaque id: market entry keys and evals subject refs.
import { describe, expect, it } from "vitest";

import { isNormalizedRequestPath } from "../src/http/guard.js";

describe("isNormalizedRequestPath", () => {
  it("allows an encoded slash in an evals subject ref", () => {
    expect(isNormalizedRequestPath("/api/evals/pr-quality/github/acme%2Fapp%231")).toBe(true);
    expect(isNormalizedRequestPath("/api/evals/pr-quality/github/acme%2Fapp%231/score")).toBe(true);
    expect(isNormalizedRequestPath("/api/evals/pr-quality/github/acme%2Fapp%231/static")).toBe(true);
  });

  it("still allows an encoded slash in a market entry id", () => {
    expect(isNormalizedRequestPath("/api/market/core%2Fjuno")).toBe(true);
    expect(isNormalizedRequestPath("/api/market/core%2Fjuno/install")).toBe(true);
  });

  it("refuses an encoded slash on any other /api route", () => {
    expect(isNormalizedRequestPath("/api/threads%2F..%2Fme")).toBe(false);
    expect(isNormalizedRequestPath("/api/agents%2Fabc")).toBe(false);
    expect(isNormalizedRequestPath("/api/evals%2Fpr-quality/github/acme%231")).toBe(false);
  });

  it("refuses an evals path with an extra segment or an encoded slash before the subject ref", () => {
    expect(isNormalizedRequestPath("/api/evals/pr-quality/github/acme%2Fapp%231/extra")).toBe(false);
    expect(isNormalizedRequestPath("/api/evals/pr%2Fquality/github/acme%231")).toBe(false);
    expect(isNormalizedRequestPath("/api/evals/pr-quality/git%2Fhub/acme%231")).toBe(false);
    expect(isNormalizedRequestPath("/api/evals/pr-quality/github/acme%2Fapp%231/score/extra")).toBe(false);
  });
});
