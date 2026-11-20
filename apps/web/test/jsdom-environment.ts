// The jsdom test environment, with Node's AbortController and AbortSignal kept.
//
// Vitest's jsdom environment puts jsdom's AbortController and AbortSignal on the global, but keeps
// Node's fetch, Request and Response (jsdom has none). On Node 24 and 26 (Undici 7, 8), Undici checks that a
// request's signal is an instance of Node's own AbortSignal, so `new Request(url, { signal })` with
// a jsdom signal throws. React Router does exactly that on every navigation of a data router, and
// the app passes signals to fetch. Node 22 accepted any signal-shaped object, which hid the mix.
//
// Here the abort pair comes from the same realm as the fetch API that consumes it. Nothing in the
// app hands a signal to a jsdom API (`addEventListener(..., { signal })`), which would need the
// opposite. In a browser there is one realm and none of this applies.
import type { Environment } from "vitest/environments";
import { builtinEnvironments } from "vitest/environments";

const jsdom = builtinEnvironments.jsdom;

const environment: Environment = {
  name: "jsdom-node-abort",
  transformMode: "web",
  async setup(global: typeof globalThis, options) {
    const { AbortController, AbortSignal } = global;
    const env = await jsdom.setup(global, options);
    Object.assign(global, { AbortController, AbortSignal });
    return env;
  },
};

export default environment;
