// The folded line diff of a proposal's text (#564): expanding a gap keeps the keyboard in place,
// the gaps opened survive a look at the formatted view, and a new text starts folded again.
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { trimmedDiff } from "../src/lib/diff";
import { ProposalTextDiff } from "../src/routes/review/ProposalTextDiff";

const doc = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i}`).join("\n");
const BEFORE = doc(60);
const AFTER = BEFORE.replace("Line 30", "Line 30 changed");

function Diff({ before, after }: { before: string; after: string }) {
  return <ProposalTextDiff label="SKILL.md" lines={trimmedDiff(before, after).lines} before={before} after={after} />;
}

const shown = () => [...document.querySelectorAll(".line-diff__line")].map((l) => l.textContent);

describe("a proposal's folded text", () => {
  it("moves keyboard focus to the lines a gap reveals", async () => {
    const u = userEvent.setup({ delay: null });
    render(<Diff before={BEFORE} after={AFTER} />);
    const gap = screen.getByRole("button", { name: "Show 25 unchanged lines" });
    gap.focus();
    await u.keyboard("{Enter}");
    expect(gap).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveTextContent("Line 0");
    // Tab goes on to the next gap, as if the revealed lines had been there all along.
    await u.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show 24 unchanged lines" }));
  });

  it("keeps the gaps opened while the formatted view is shown", async () => {
    const u = userEvent.setup({ delay: null });
    render(<Diff before={BEFORE} after={AFTER} />);
    await u.click(screen.getByRole("button", { name: "Show 25 unchanged lines" }));
    expect(shown()[0]).toBe("Line 0");
    await u.click(screen.getByRole("radio", { name: "Formatted" }));
    await u.click(screen.getByRole("radio", { name: "Line changes" }));
    expect(shown()[0]).toBe("Line 0");
    expect(screen.queryByRole("button", { name: "Show 25 unchanged lines" })).toBeNull();
  });

  it("starts folded again when the text changes, so no gap opens by an old position", async () => {
    const u = userEvent.setup({ delay: null });
    const { rerender } = render(<Diff before={BEFORE} after={AFTER} />);
    await u.click(screen.getByRole("button", { name: "Show 25 unchanged lines" }));
    const later = BEFORE.replace("Line 50", "Line 50 changed");
    rerender(<Diff before={BEFORE} after={later} />);
    expect(screen.getByRole("button", { name: "Show 45 unchanged lines" })).toBeInTheDocument();
    expect(shown()[0]).toBe("Line 45");
  });
});
