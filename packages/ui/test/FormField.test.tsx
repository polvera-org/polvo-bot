import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FormField, FormStack } from "../src/index.js";

describe("FormField", () => {
  it("is a group named by its label and described by its help", () => {
    render(
      <FormField label="Where it thinks" description="The program that runs the agent." optional>
        <button type="button">claude</button>
      </FormField>,
    );
    const group = screen.getByRole("group", { name: /Where it thinks/ });
    expect(group).toHaveClass("polvo-form-field--stack");
    expect(group).toHaveAccessibleDescription("The program that runs the agent.");
    expect(screen.getByText("optional")).toHaveClass("polvo-form-field__optional");
  });

  it("shows the error as an alert and adds it to the description", () => {
    render(
      <FormField label="Budget" description="Per month." error="Enter a number above zero.">
        <input aria-label="Budget amount" />
      </FormField>,
    );
    const group = screen.getByRole("group", { name: "Budget" });
    expect(group).toHaveClass("polvo-form-field--invalid");
    expect(group).toHaveAccessibleDescription("Per month. Enter a number above zero.");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a number above zero.");
  });

  it("row layout; a function child receives the ids", () => {
    render(
      <FormField
        layout="row"
        label="Ask before spending"
        description="It waits for your OK."
        error="x"
      >
        {({ labelId, describedBy, invalid }) => (
          <input
            type="checkbox"
            aria-labelledby={labelId}
            aria-describedby={describedBy}
            aria-invalid={invalid}
          />
        )}
      </FormField>,
    );
    const box = screen.getByRole("checkbox", { name: "Ask before spending" });
    expect(box).toHaveAccessibleDescription("It waits for your OK. x");
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("group")).toHaveClass("polvo-form-field--row");
  });
});

describe("FormStack", () => {
  it("is a form without native validation that submits", () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const { container } = render(
      <FormStack onSubmit={onSubmit} aria-label="Agent">
        <input required aria-label="Name" />
        <button type="submit">Save</button>
      </FormStack>,
    );
    const form = container.querySelector("form")!;
    expect(form).toHaveClass("polvo-form-stack");
    expect(form.noValidate).toBe(true);
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});
