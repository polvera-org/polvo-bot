import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { Badge } from "../src/index.js";

describe("Badge", () => {
  it("renders children with the variant class", () => {
    render(<Badge variant="success">Active</Badge>);
    const el = screen.getByText("Active");
    expect(el).toHaveClass("polvo-badge", "polvo-badge--success");
  });

  it("defaults to the neutral variant", () => {
    render(<Badge>New</Badge>);
    expect(screen.getByText("New")).toHaveClass("polvo-badge--neutral");
  });

  it("forwards ref, className and native props", () => {
    const ref = createRef<HTMLSpanElement>();
    render(
      <Badge ref={ref} variant="danger" className="mine" data-x="1" title="failed">
        Failed
      </Badge>,
    );
    expect(ref.current).toBeInstanceOf(HTMLSpanElement);
    expect(ref.current).toHaveClass("polvo-badge--danger", "mine");
    expect(ref.current).toHaveAttribute("data-x", "1");
    expect(ref.current).toHaveAttribute("title", "failed");
  });

  it("a dot badge is a status: sentence-case sans, not the uppercase mono of a label badge", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../src/components/Badge/Badge.css"),
      "utf8",
    );
    const rule = /\.polvo-badge--dot\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(rule).toContain("text-transform: none");
    expect(rule).toContain("font-family: var(--polvo-font-sans)");
    expect(rule).toMatch(/letter-spacing:\s*var\(--polvo-body-tracking\)/);
  });
});
