// Types of generate.mjs, for the web test that runs it (automation-fixtures.test.ts).

/** The generated files, relative to the repository root. */
export const FIXTURE_FILES: { catalog: string; bundled: string; golden: string };

/** The packages the generator reads; their modules, as loaded. */
export interface FixturePackages {
  kernel: unknown;
  automations: unknown;
  pagesTools: unknown;
  workStatus: unknown;
  bundles: unknown;
  research: unknown;
  slack: unknown;
}

/** Prettier's module (`import("prettier")`). */
export interface Prettier {
  resolveConfig(file: string): Promise<Record<string, unknown> | null>;
  format(text: string, options: Record<string, unknown>): Promise<string>;
}

/** The files' formatted text: { [FIXTURE_FILES path]: text }. */
export function fixtureFiles(
  pkgs: FixturePackages,
  prettier: Prettier,
  root: string,
): Promise<Record<string, string>>;
