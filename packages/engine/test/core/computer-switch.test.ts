// POLVO_COMPUTER, the instance switch for computer runs (agent's computer design, section 2):
// off by default, on only for "on".
import { describe, expect, it } from "vitest";
import { computerOnFrom, engineConfigFromEnv } from "../../src/core/context.js";

describe("POLVO_COMPUTER", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["off", false],
    ["1", false],
    ["true", false],
    ["onn", false],
    ["on", true],
    [" ON ", true],
  ])("%j → on %s (anything but on is off)", (raw, on) => {
    expect(computerOnFrom(raw)).toBe(on);
    const env = { POLVO_DATA_DIR: "/srv/polvo", ...(raw === undefined ? {} : { POLVO_COMPUTER: raw }) };
    expect(engineConfigFromEnv(env).computerOn).toBe(on);
  });
});
