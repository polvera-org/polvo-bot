import type { ImgHTMLAttributes } from "react";

import type { SiteImageSource } from "./types.js";

export interface ResponsiveImgProps extends Omit<
  ImgHTMLAttributes<HTMLImageElement>,
  keyof SiteImageSource | "children"
> {
  image: SiteImageSource;
  /** Above-the-fold images load eagerly and with high priority (LCP). */
  priority?: boolean;
}

/** `<img>` (or `<picture>` when extra formats are given) with intrinsic size and lazy loading. */
export function ResponsiveImg({ image, priority = false, ...rest }: ResponsiveImgProps) {
  const img = (
    <img
      {...rest}
      src={image.src}
      srcSet={image.srcSet}
      sizes={image.sizes}
      width={image.width}
      height={image.height}
      alt={image.alt}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      fetchPriority={priority ? "high" : undefined}
    />
  );
  if (!image.sources?.length) return img;
  return (
    <picture>
      {image.sources.map((s) => (
        <source
          key={`${s.type}-${s.srcSet}`}
          type={s.type}
          srcSet={s.srcSet}
          sizes={s.sizes ?? image.sizes}
        />
      ))}
      {img}
    </picture>
  );
}
