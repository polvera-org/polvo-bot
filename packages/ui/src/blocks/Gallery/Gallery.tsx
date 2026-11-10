import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";
import { useDomId } from "../internal/ids.js";
import { ResponsiveImg } from "../internal/ResponsiveImg.js";
import type { SiteImageSource } from "../internal/types.js";
import { useSiteLocale } from "../Site/index.js";

export interface GalleryImage extends SiteImageSource {
  caption?: string;
}

export interface GalleryProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** 1 to 24 images. Every image needs alt text (a required field). */
  images: ReadonlyArray<GalleryImage>;
  /** Thumbnail columns on wide screens. Default 3. */
  columns?: 2 | 3 | 4;
  /** Anchor id. The lightbox closes back to it. Default: generated. */
  id?: string;
}

const MAX_IMAGES = 24;

/**
 * Thumbnail grid with a lightbox. The lightbox is pure CSS (`:target`): every thumbnail is a link
 * to its own full-size view, so it works with no script, and the back button closes it.
 * Limits: no Escape key, no focus trap.
 */
export function Gallery({ images, columns = 3, id, className, ...rest }: GalleryProps) {
  const { strings } = useSiteLocale();
  const galleryId = useDomId("gallery", id);
  if (images.length > MAX_IMAGES) {
    throw new Error(`Gallery supports at most ${MAX_IMAGES} images, got ${images.length}`);
  }
  if (images.length === 0) return null;
  const viewId = (i: number) => `${galleryId}-${i + 1}`;
  const total = images.length;
  return (
    <div {...rest} id={galleryId} className={cx("polvo-site-gallery", className)}>
      <ul className="polvo-site-gallery__grid" data-columns={columns}>
        {images.map((image, i) => (
          <li key={viewId(i)}>
            <a
              className="polvo-site-gallery__thumb"
              href={`#${viewId(i)}`}
              aria-label={`${strings.viewLarger}: ${image.alt}`}
            >
              <ResponsiveImg image={image} />
            </a>
          </li>
        ))}
      </ul>
      {images.map((image, i) => (
        <div
          key={viewId(i)}
          id={viewId(i)}
          className="polvo-site-lightbox"
          role="group"
          aria-label={strings.imageOf(i + 1, total)}
        >
          <a
            className="polvo-site-lightbox__backdrop"
            href={`#${galleryId}`}
            tabIndex={-1}
            aria-hidden="true"
          />
          <figure className="polvo-site-lightbox__figure">
            <ResponsiveImg image={{ ...image, sizes: "100vw" }} />
            {image.caption ? (
              <figcaption className="polvo-site-lightbox__caption">{image.caption}</figcaption>
            ) : null}
          </figure>
          <a className="polvo-site-lightbox__close" href={`#${galleryId}`}>
            {strings.close}
          </a>
          {total > 1 ? (
            <>
              <a
                className="polvo-site-lightbox__nav polvo-site-lightbox__nav--prev"
                href={`#${viewId((i + total - 1) % total)}`}
                aria-label={strings.previousImage}
              >
                <span aria-hidden="true">‹</span>
              </a>
              <a
                className="polvo-site-lightbox__nav polvo-site-lightbox__nav--next"
                href={`#${viewId((i + 1) % total)}`}
                aria-label={strings.nextImage}
              >
                <span aria-hidden="true">›</span>
              </a>
            </>
          ) : null}
        </div>
      ))}
    </div>
  );
}
