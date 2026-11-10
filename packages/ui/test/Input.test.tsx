import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { Input } from "../src/index.js";

describe("Input", () => {
  it("associates label, hint and error", () => {
    render(<Input label="Name" hint="Your name" error="Required" />);
    const input = screen.getByLabelText("Name");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveClass("polvo-input", "polvo-input--invalid");
    expect(input).toHaveAccessibleDescription("Your name Required");
  });

  it("is not invalid without error", () => {
    render(<Input label="Name" />);
    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
  });

  it("forwards ref and native props, accepts typing", async () => {
    const ref = createRef<HTMLInputElement>();
    render(<Input ref={ref} label="Q" placeholder="type" name="q" />);
    const input = screen.getByPlaceholderText("type");
    await userEvent.setup().type(input, "hi");
    expect(ref.current).toBe(input);
    expect(input).toHaveValue("hi");
    expect(input).toHaveAttribute("name", "q");
  });
});
