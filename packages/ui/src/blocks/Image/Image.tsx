import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { ResponsiveImg } from "../internal/ResponsiveImg.js";
import type { SiteImageSource } from "../internal/types.js";

export interface ImageProps extends Omit<HTMLAttributes<HTMLElement>, "children">, SiteImageSource {
  caption?: string;
  /** Eager + high priority. Only for the first image on screen. */
  priority?: boolean;
}

/** One responsive picture with required alt text and an optional caption. */
export function Image({
  src,
  srcSet,
  sizes,
  width,
  height,
  alt,
  sources,
  caption,
  priority,
  className,
  ...rest
}: ImageProps) {
  return (
    <figure {...rest} className={cx("polvo-site-image", className)}>
      <ResponsiveImg
        image={{ src, srcSet, sizes, width, height, alt, sources }}
        priority={priority}
      />
      {caption ? <figcaption className="polvo-site-image__caption">{caption}</figcaption> : null}
    </figure>
  );
}
