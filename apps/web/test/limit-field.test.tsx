import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { LimitField } from "../src/routes/automations/editor/fields";

/** "Skip large pull requests" (`widget: "limit"`): off stores nothing, on shows the number. */
function Harness({ initial, seen }: { initial?: number; seen: (number | undefined)[] }) {
  const [value, setValue] = useState<number | undefined>(initial);
  return (
    <LimitField
      label="Skip large pull requests"
      hint="Off: every pull request is reviewed, whatever its size."
      numberLabel="Max changed lines"
      suggested={3000}
      min={100}
      max={20_000}
      value={value}
      onChange={(v) => {
        seen.push(v);
        setValue(v);
      }}
    />
  );
}

describe("LimitField", () => {
  it("is off with no number stored, and switching it on fills in the suggested limit", async () => {
    const user = userEvent.setup();
    const seen: (number | undefined)[] = [];
    render(<Harness seen={seen} />);
    const toggle = screen.getByRole("switch", { name: "Skip large pull requests" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("spinbutton", { name: "Max changed lines" })).toBeNull();

    await user.click(toggle);
    expect(seen).toEqual([3000]);
    expect(screen.getByRole<HTMLInputElement>("spinbutton", { name: "Max changed lines" }).value).toBe("3000");

    await user.click(toggle);
    expect(seen).toEqual([3000, undefined]);
    expect(screen.queryByRole("spinbutton", { name: "Max changed lines" })).toBeNull();
  });

  it("shows a stored number switched on, and asks for one when it is emptied", async () => {
    const user = userEvent.setup();
    const seen: (number | undefined)[] = [];
    render(<Harness initial={8000} seen={seen} />);
    expect(screen.getByRole("switch", { name: "Skip large pull requests" })).toHaveAttribute("aria-checked", "true");
    const field = screen.getByRole<HTMLInputElement>("spinbutton", { name: "Max changed lines" });
    expect(field.value).toBe("8000");

    await user.clear(field);
    expect(seen.at(-1)).toBeUndefined();
    expect(screen.getByRole("switch", { name: "Skip large pull requests" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Enter a number, or switch this off.")).toBeInTheDocument();

    await user.type(field, "5000");
    expect(seen.at(-1)).toBe(5000);
    expect(screen.queryByText("Enter a number, or switch this off.")).toBeNull();
  });
});
