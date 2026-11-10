import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ThemeProvider, applyThemeOverrides, setTheme } from "../src/index.js";

describe("theme helpers", () => {
  it("setTheme sets and clears data-theme", () => {
    setTheme("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    setTheme("light");
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    setTheme("system");
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });

  it("applyThemeOverrides manages a single style tag", () => {
    applyThemeOverrides(":root{--polvo-accent:red}");
    applyThemeOverrides(":root{--polvo-accent:blue}");
    const tags = document.querySelectorAll("#polvo-theme-overrides");
    expect(tags).toHaveLength(1);
    expect(tags[0]?.textContent).toContain("blue");
    applyThemeOverrides("");
    expect(document.getElementById("polvo-theme-overrides")).toBeNull();
  });

  it("ThemeProvider applies mode + overrides and cleans up", () => {
    const { unmount } = render(
      <ThemeProvider mode="dark" overrides=".x{color:red}">
        <span>hi</span>
      </ThemeProvider>,
    );
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(document.getElementById("polvo-theme-overrides")).not.toBeNull();
    unmount();
    expect(document.getElementById("polvo-theme-overrides")).toBeNull();
    setTheme("system");
  });
});
