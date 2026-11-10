import { describe, expect, it } from "vitest";

import { safeHref } from "../src/lib/links";

describe("safeHref", () => {
  it("passes web and mail addresses", () => {
    expect(safeHref("https://github.com/acme/site/pull/4")).toBe(
      "https://github.com/acme/site/pull/4",
    );
    expect(safeHref(" http://localhost:4430/p/site/ ")).toBe("http://localhost:4430/p/site/");
    expect(safeHref("mailto:hello@example.com")).toBe("mailto:hello@example.com");
  });

  it("drops anything that is not a web or mail address", () => {
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref(" JavaScript:alert(1)")).toBeUndefined();
    expect(safeHref("data:text/html,<script>1</script>")).toBeUndefined();
    expect(safeHref("/etc/passwd")).toBeUndefined();
    expect(safeHref("")).toBeUndefined();
    expect(safeHref(null)).toBeUndefined();
    expect(safeHref(undefined)).toBeUndefined();
  });
});
