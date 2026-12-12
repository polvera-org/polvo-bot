export const SOURCES = ["apps/*/src/**/*.{ts,tsx}", "packages/**/src/**/*.{ts,tsx}"];
export const MAX_LINES_PER_FUNCTION = { max: 150, skipBlankLines: true, skipComments: true };
export const LARGE_FILE_LIMIT = 500;
export const HEALTH_TARGET = {
  complexity: ["warn", 20],
  "max-depth": ["warn", 4],
  "max-lines-per-function": ["warn", MAX_LINES_PER_FUNCTION],
  "max-params": ["warn", 5],
  "max-lines": ["warn", { max: LARGE_FILE_LIMIT, skipBlankLines: true, skipComments: true }],
  "max-nested-callbacks": ["warn", 4],
};
