/** Heading level for a block's own heading. Pages own the h1; blocks default to the next level down. */
export type SiteHeadingLevel = 1 | 2 | 3 | 4;

/** An already-processed image: blocks never resize or encode, they only render what they are given. */
export interface SiteImageSource {
  src: string;
  /** `"/assets/a-480.webp 480w, /assets/a-960.webp 960w"`. */
  srcSet?: string;
  sizes?: string;
  /** Intrinsic pixel size of `src`. Required so the browser reserves space (no layout shift). */
  width: number;
  height: number;
  /** Required. Describe the picture; use `""` only for purely decorative images. */
  alt: string;
  /** Extra formats tried first (e.g. webp), with `src`/`srcSet` as the fallback. */
  sources?: ReadonlyArray<{ type: string; srcSet: string; sizes?: string }>;
}

/**
 * A button-styled link. Pick exactly one target: `href` (page, anchor, https), or a contact
 * shortcut (`whatsapp`, `phone`, `email`) that the block turns into a well-formed link.
 */
export type SiteAction = {
  label: string;
  variant?: "primary" | "secondary";
} & (
  { href: string } | { whatsapp: string; message?: string } | { phone: string } | { email: string }
);
