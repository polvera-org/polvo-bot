import type { IconGlyph } from "@polvo/ui";
import { createElement, forwardRef, type ComponentProps } from "react";

/**
 * A Phosphor glyph in the house weight. The lists of places and destinations hand their icons to
 * other screens as components: drawn bare (`<place.icon />`) or through the kit's `Icon`, they
 * come out bold either way, and a caller can still ask for `fill` to mark the current one.
 */
export function house(glyph: IconGlyph): IconGlyph {
  const Bold = forwardRef<SVGSVGElement, ComponentProps<IconGlyph>>((props, ref) =>
    createElement(glyph, { weight: "bold", "aria-hidden": true, ...props, ref }),
  );
  Bold.displayName = glyph.displayName ?? "Glyph";
  return Bold;
}
