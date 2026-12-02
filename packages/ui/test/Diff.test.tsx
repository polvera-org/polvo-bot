import { readFileSync } from "node:fs";
import { join } from "node:path";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Diff, DiffCounts, FilePath, type DiffLine } from "../src/index.js";

const lines: DiffLine[] = [
  { kind: "same", text: "export function formatDay(iso: string) {" },
  { kind: "removed", text: "  return iso.slice(0, 10);" },
  { kind: "added", text: "  return localDate(iso);" },
  { kind: "added", text: "" },
];

describe("Diff", () => {
  it("draws one file: its path, its counts, and each line signed for sight and for a screen reader", () => {
    const { container } = render(<Diff path="site/src/lib/date.ts" hunks={[lines]} />);
    expect(container.querySelector(".polvo-file-path__dir")).toHaveTextContent("site/src/lib/");
    expect(container.querySelector(".polvo-diff-counts")).toHaveTextContent("+2−1");
    const box = screen.getByRole("region", { name: "Changes in site/src/lib/date.ts" });
    expect(box).toHaveClass("polvo-scroll");
    expect(box).toHaveAttribute("tabindex", "0");
    const drawn = [...box.querySelectorAll(".polvo-diff__line")];
    expect(drawn.map((l) => l.getAttribute("data-kind"))).toEqual(["same", "removed", "added", "added"]);
    expect(drawn[1]).toHaveTextContent("−Removed: return iso.slice(0, 10);");
    expect(drawn[2]).toHaveTextContent("+Added: return localDate(iso);");
    // No line numbers: an edit's numbers are its fragment's, not the file's.
    expect(box).not.toHaveTextContent(/Line \d/);
  });

  it("sets each block apart", () => {
    const { container } = render(<Diff path="a.ts" hunks={[lines, lines]} />);
    expect(container.querySelectorAll(".polvo-diff__hunk")).toHaveLength(2);
    expect(container.querySelector(".polvo-diff-counts")).toHaveTextContent("+4−2");
  });

  it("says why when the text is not shown, never an empty box", () => {
    const { container, rerender } = render(<Diff path=".env.local" />);
    expect(screen.queryByRole("region")).toBeNull();
    expect(container).toHaveTextContent("Contents not shown");
    rerender(<Diff path="logo.png" hunks={[]} note="Contents not shown: a binary file" />);
    expect(container).toHaveTextContent("Contents not shown: a binary file");
    expect(container.querySelector(".polvo-diff-counts")).toBeNull();
  });

  it("scrolls a long line sideways inside the box, never wrapping it", () => {
    const css = readFileSync(join(import.meta.dirname, "../src/components/Diff/Diff.css"), "utf8");
    expect(/\.polvo-diff__line\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/white-space:\s*pre;/);
    expect(/\.polvo-diff__box\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/overflow:\s*auto/);
    expect(/\.polvo-diff__lines\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/width:\s*max-content/);
    expect(/\.polvo-diff\s*\{([^}]*)\}/.exec(css)![1]).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
  });
});

describe("DiffCounts and FilePath", () => {
  it("print the two counts and a path with a quiet folder", () => {
    const { container } = render(
      <>
        <DiffCounts added={8} removed={3} />
        <FilePath path="README.md" />
      </>,
    );
    expect(container.querySelector(".polvo-diff-counts__add")).toHaveTextContent("+8");
    expect(container.querySelector(".polvo-diff-counts__del")).toHaveTextContent("−3");
    expect(container.querySelector(".polvo-file-path__dir")).toBeNull();
    expect(container.querySelector(".polvo-file-path")).toHaveTextContent("README.md");
  });
});
