import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { Textarea } from "../src/index.js";

describe("Textarea", () => {
  it("associates label, hint and error", () => {
    render(<Textarea label="Bio" hint="Short" error="Required" />);
    const ta = screen.getByLabelText("Bio");
    expect(ta.tagName).toBe("TEXTAREA");
    expect(ta).toHaveAttribute("aria-invalid", "true");
    expect(ta).toHaveClass("polvo-textarea", "polvo-textarea--invalid");
    expect(ta).toHaveAccessibleDescription("Short Required");
  });

  it("is not invalid without error", () => {
    render(<Textarea label="Bio" />);
    expect(screen.getByLabelText("Bio")).not.toHaveAttribute("aria-invalid");
  });

  it("forwards ref and native props, accepts typing", async () => {
    const ref = createRef<HTMLTextAreaElement>();
    render(<Textarea ref={ref} label="Q" placeholder="type" name="q" />);
    const ta = screen.getByPlaceholderText("type");
    await userEvent.setup().type(ta, "hi");
    expect(ref.current).toBe(ta);
    expect(ta).toHaveValue("hi");
    expect(ta).toHaveAttribute("name", "q");
    expect(ta).toHaveAttribute("rows", "3");
  });

  it("adds the autosize class and calls onInput", async () => {
    const onInput = vi.fn();
    render(<Textarea autosize onInput={onInput} aria-label="Notes" />);
    const ta = screen.getByRole("textbox", { name: "Notes" });
    expect(ta).toHaveClass("polvo-textarea--autosize");
    await userEvent.setup().type(ta, "x");
    expect(onInput).toHaveBeenCalled();
  });

  it("resizes to scrollHeight when autosize", () => {
    render(<Textarea autosize aria-label="Notes" />);
    const ta = screen.getByRole("textbox", { name: "Notes" });
    Object.defineProperty(ta, "scrollHeight", { configurable: true, value: 120 });
    fireEvent.input(ta);
    expect(ta.style.height).toBe("120px");
  });
});
