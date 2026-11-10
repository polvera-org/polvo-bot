import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const BLOCKS = join(dirname(fileURLToPath(import.meta.url)), "../../src/blocks");
const dirs = readdirSync(BLOCKS, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== "internal")
  .map((e) => e.name);

const HEADINGS = [
  "## Import",
  "## Props",
  "## Examples",
  "## Do / Don't",
  "## Theming hooks",
  "## Accessibility",
];

describe("block USAGE.md (AC-17)", () => {
  it("covers every launch block", () => {
    for (const name of [
      "SiteNav",
      "Hero",
      "Section",
      "Grid",
      "Text",
      "Image",
      "Gallery",
      "CardGrid",
      "PriceList",
      "ContactInfo",
      "CTA",
      "Footer",
      "Testimonials",
      "FAQ",
    ]) {
      expect(dirs).toContain(name);
    }
  });

  it.each(dirs)("%s ships USAGE.md, CSS and an index", (name) => {
    for (const file of ["USAGE.md", `${name}.css`, "index.ts"]) {
      expect(existsSync(join(BLOCKS, name, file)), `${name}/${file}`).toBe(true);
    }
    const usage = readFileSync(join(BLOCKS, name, "USAGE.md"), "utf8");
    for (const heading of HEADINGS) expect(usage, `${name}: ${heading}`).toContain(heading);
  });
});
