import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Input, PanelSection, Property, PropertyList } from "../src/index.js";

describe("PropertyList", () => {
  it("renders label-left rows around their controls", () => {
    render(
      <PropertyList>
        <Property label="Email">
          <Input aria-label="Email" variant="ghost" defaultValue="hi@acme.test" />
        </Property>
        <Property label="Added">Oct 25</Property>
      </PropertyList>,
    );
    expect(screen.getByText("Email")).toHaveClass("polvo-prop__label");
    expect(screen.getByRole("textbox", { name: "Email" })).toHaveValue("hi@acme.test");
    expect(screen.getByText("Oct 25")).toHaveClass("polvo-prop__value");
  });
});

describe("PanelSection", () => {
  it("is a region named by its heading, with an aside", () => {
    render(
      <PanelSection title="People" aside={2}>
        <p>Maria</p>
      </PanelSection>,
    );
    const region = screen.getByRole("region", { name: "People" });
    expect(region).toHaveTextContent("Maria");
    expect(screen.getByRole("heading", { level: 3, name: "People" })).toBeInTheDocument();
    expect(region).toHaveTextContent("2");
  });
});
