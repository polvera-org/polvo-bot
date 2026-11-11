import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// The scene tests step a fake clock synchronously for seconds at a time, so several in a row never
// let the worker read its messages from vitest; under load the gap passed vitest's 60 s RPC
// timeout ("Timeout calling onTaskUpdate") with every test green. One macrotask turn after each
// test lets the replies in. setImmediate is never faked here.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

afterEach(() => {
  /* a test that only reads files runs without a DOM (`@vitest-environment node`) */
  if (typeof document === "undefined") return;
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.className = "";
  window.localStorage.clear();
});
