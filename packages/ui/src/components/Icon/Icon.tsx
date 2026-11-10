import type { Icon as PhosphorIcon, IconWeight as PhosphorWeight } from "@phosphor-icons/react";
import type { SVGAttributes } from "react";

import { cx } from "../../internal/cx.js";

/** A Phosphor icon component (phosphoricons.com), the product's one icon set. */
export type IconGlyph = PhosphorIcon;
/** `bold` is the house weight. `fill` marks the current item of a set; `regular` is for 40px+. */
export type IconWeight = PhosphorWeight;

export interface IconProps extends Omit<SVGAttributes<SVGSVGElement>, "children"> {
  /**
   * The Phosphor icon to draw. Import it one file each, so only the icons a screen draws ship:
   * `import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";`
   */
  icon: IconGlyph;
  /** Pixels, or any CSS length. Default 18. A parent that sizes its `svg` in CSS still wins. */
  size?: number | string;
  weight?: IconWeight;
  /** Accessible name. Leave it out when words next to the icon, or the control, say it. */
  label?: string;
}

/**
 * One Phosphor icon in the house style: bold, in the text colour, decorative unless labelled.
 * Every icon in the kit and the app goes through this, so weight and size stay consistent.
 */
export function Icon({
  icon: Glyph,
  size = 18,
  weight = "bold",
  label,
  className,
  ...rest
}: IconProps) {
  return (
    <Glyph
      {...rest}
      className={cx("polvo-glyph", className)}
      size={size}
      weight={weight}
      focusable="false"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    />
  );
}
