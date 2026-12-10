import { githubFixNodeConfig } from "@polvo/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { LinesField } from "../src/routes/automations/editor/fields";

/** A step's list field (`widget: "lines"`, e.g. Checks): one entry per line. */
function Harness({ initial, seen }: { initial: string[]; seen: string[][] }) {
  const [value, setValue] = useState(initial);
  return (
    <LinesField
      label="Checks"
      hint="One per line."
      error={value.length > 5 ? "Too many checks." : undefined}
      value={value}
      onChange={(v) => {
        seen.push(v);
        setValue(v);
      }}
    />
  );
}

describe("LinesField", () => {
  it("shows an existing list one entry per line", () => {
    render(<Harness initial={["cargo fmt --all --check", "cargo test"]} seen={[]} />);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Checks/ }).value).toBe(
      "cargo fmt --all --check\ncargo test",
    );
  });

  it("saves each non-empty, trimmed line as one entry, and keeps a new empty line while typing", async () => {
    const user = userEvent.setup();
    const seen: string[][] = [];
    render(<Harness initial={[]} seen={seen} />);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Checks/ });
    await user.type(box, "  cargo fmt --all --check  {Enter}");
    expect(seen.at(-1)).toEqual(["cargo fmt --all --check"]);
    expect(box.value).toBe("  cargo fmt --all --check  \n");
    await user.type(box, "{Enter}cargo test");
    expect(seen.at(-1)).toEqual(["cargo fmt --all --check", "cargo test"]);
    expect(githubFixNodeConfig.shape.checks.safeParse(seen.at(-1)).success).toBe(true);
  });

  it("edits an existing entry and drops a line that is emptied", async () => {
    const user = userEvent.setup();
    const seen: string[][] = [];
    render(<Harness initial={["a", "b"]} seen={seen} />);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /Checks/ });
    await user.type(box, "c");
    expect(seen.at(-1)).toEqual(["a", "bc"]);
    await user.clear(box);
    expect(seen.at(-1)).toEqual([]);
  });

  it("shows the schema's error on the field when there are too many", async () => {
    const user = userEvent.setup();
    const seen: string[][] = [];
    render(<Harness initial={["1", "2", "3", "4", "5"]} seen={seen} />);
    await user.type(screen.getByRole("textbox", { name: /Checks/ }), "{Enter}6");
    expect(seen.at(-1)).toHaveLength(6);
    expect(githubFixNodeConfig.shape.checks.safeParse(seen.at(-1)).success).toBe(false);
    expect(screen.getByText("Too many checks.")).toBeInTheDocument();
  });
});
