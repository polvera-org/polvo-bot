import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  AheadBehind,
  ChangesCount,
  GitMark,
  aheadBehindWords,
  changesInsideWords,
  statusWords,
} from "../src/routes/folders/GitMark";

describe("GitMark", () => {
  it.each([
    ["modified", "M"],
    ["added", "A"],
    ["deleted", "D"],
    ["untracked", "U"],
    ["conflicted", "C"],
  ] as const)("draws %s as %s, hidden from assistive tech", (status, letter) => {
    const { container } = render(<GitMark status={status} />);
    const el = container.firstElementChild!;
    expect(el.textContent).toBe(letter);
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.getAttribute("title")).toBe(statusWords(status));
  });

  it("draws nothing for ignored, null or undefined", () => {
    for (const s of ["ignored", null, undefined] as const) {
      const { container } = render(<GitMark status={s} />);
      expect(container.firstChild).toBeNull();
    }
  });

  it("has the words", () => {
    expect(statusWords("modified")).toBe("modified, not committed");
    expect(statusWords("added")).toBe("new, not committed");
    expect(statusWords("deleted")).toBe("deleted, not committed");
    expect(statusWords("untracked")).toBe("new, not tracked by git");
    expect(statusWords("conflicted")).toBe("has a merge conflict");
    expect(statusWords("ignored")).toBe("ignored by git");
    expect(statusWords(null)).toBe("");
  });
});

describe("AheadBehind", () => {
  it("words: plural, singular, up to date, no upstream", () => {
    expect(aheadBehindWords({ ahead: 2, behind: 1, upstream: "origin/main" })).toBe(
      "2 commits not pushed, 1 to pull",
    );
    expect(aheadBehindWords({ ahead: 1, behind: 0, upstream: "origin/main" })).toBe(
      "1 commit not pushed",
    );
    expect(aheadBehindWords({ ahead: 0, behind: 3, upstream: "origin/main" })).toBe("3 to pull");
    expect(aheadBehindWords({ ahead: 0, behind: 0, upstream: "origin/main" })).toBe(
      "Up to date with origin/main",
    );
    expect(aheadBehindWords({ ahead: null, behind: null, upstream: null })).toBe("No upstream");
  });

  it("draws both counts and says the words", () => {
    render(<AheadBehind ahead={2} behind={1} upstream="origin/main" />);
    expect(screen.getByText("2 commits not pushed, 1 to pull")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
  });

  it("draws no counts without an upstream, but still says so", () => {
    const { container } = render(<AheadBehind ahead={null} behind={null} upstream={null} />);
    expect(screen.getByText("No upstream")).toBeTruthy();
    expect(container.querySelectorAll("svg")).toHaveLength(0);
  });
});

describe("ChangesCount", () => {
  it("words singular and plural", () => {
    expect(changesInsideWords(1)).toBe("1 change inside");
    expect(changesInsideWords(3)).toBe("3 changes inside");
  });

  it("draws the count with words for screen readers, nothing at zero", () => {
    const { container, rerender } = render(<ChangesCount n={3} />);
    expect(screen.getByText("3 changes inside")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    rerender(<ChangesCount n={0} />);
    expect(container.firstChild).toBeNull();
  });
});
