// The skills API (`@polvo/shared`) and the bundle loader cap a skill's support files the same way:
// a Market skill the loader accepts must be one the API stores, and the reverse.
import { describe, expect, it } from "vitest";

import * as api from "@polvo/shared";

import * as loader from "../src/load.js";

describe("support file limits", () => {
  it("the loader's caps equal the skills API's", () => {
    expect({
      SKILL_FILES_MAX: loader.SKILL_FILES_MAX,
      SKILL_FILES_MAX_BYTES: loader.SKILL_FILES_MAX_BYTES,
      SKILL_FILE_PATH_MAX: loader.SKILL_FILE_PATH_MAX,
    }).toEqual({
      SKILL_FILES_MAX: api.SKILL_FILES_MAX,
      SKILL_FILES_MAX_BYTES: api.SKILL_FILES_MAX_BYTES,
      SKILL_FILE_PATH_MAX: api.SKILL_FILE_PATH_MAX,
    });
  });
});
