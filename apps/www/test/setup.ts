import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no 2D canvas. Returning null is what a browser without one does, and it is the
// path the page must survive: the still mark stays and the character engine is never loaded.
HTMLCanvasElement.prototype.getContext = (() =>
  null) as typeof HTMLCanvasElement.prototype.getContext;

afterEach(cleanup);
