import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  /* a test that only reads files runs without a DOM (`@vitest-environment node`) */
  if (typeof document === "undefined") return;
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.className = "";
  window.localStorage.clear();
});
