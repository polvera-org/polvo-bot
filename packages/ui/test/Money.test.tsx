import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Money, Stat, formatMoney } from "../src/index.js";

describe("formatMoney", () => {
  it("formats decimal strings exactly with Intl", () => {
    expect(formatMoney("1250.50", "USD", { locale: "en-US" })).toBe("$1,250.50");
    expect(formatMoney("0.10", "EUR", { locale: "en-US" })).toBe("€0.10");
    // no float rounding for big decimal strings
    expect(formatMoney("12345678901234.99", "USD", { locale: "en-US" })).toBe(
      "$12,345,678,901,234.99",
    );
  });

  it("direction adds + / − to the absolute amount; plain negatives use −", () => {
    expect(formatMoney("500", "USD", { locale: "en-US", direction: "in" })).toBe("+$500.00");
    expect(formatMoney("-500", "USD", { locale: "en-US", direction: "out" })).toBe("−$500.00");
    expect(formatMoney("-42.5", "USD", { locale: "en-US" })).toBe("−$42.50");
  });

  it("falls back for invalid input or currency", () => {
    expect(formatMoney("abc", "USD")).toBe("abc USD");
    expect(formatMoney("10", "NOT_A_CODE")).toBe("10 NOT_A_CODE");
  });
});

describe("Money", () => {
  it("renders tabular, colored by direction", () => {
    render(<Money amount="500" currency="USD" locale="en-US" direction="in" data-testid="m" />);
    const m = screen.getByTestId("m");
    expect(m).toHaveTextContent("+$500.00");
    expect(m).toHaveClass("polvo-money", "polvo-num", "polvo-money--in");
  });
});

describe("Stat", () => {
  it("static tile shows label, value, hint and tone", () => {
    render(<Stat label="Overdue" value="$120.00" hint="2 payments" tone="negative" />);
    const value = screen.getByText("$120.00");
    expect(value).toHaveClass("polvo-stat__value", "polvo-num");
    expect(value.closest(".polvo-stat")).toHaveClass("polvo-stat--negative");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("with onClick it's a toggle button", () => {
    render(<Stat label="To receive" value="$1.00" onClick={() => {}} selected />);
    expect(screen.getByRole("button", { name: /To receive/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
