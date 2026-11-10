import type { SVGAttributes } from "react";

/**
 * polvera's minimal mark: wizard hat, round glasses. Solid ink in `currentColor`, so it follows
 * the theme. Decorative unless given a `title`.
 */
export function PolveraMark({ title, ...rest }: SVGAttributes<SVGSVGElement> & { title?: string }) {
  return (
    <svg
      viewBox="0 0 100 100"
      width="100%"
      height="100%"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
      {...rest}
    >
      <path fill="currentColor" d="M31 53C37 37 42 24 48 13L63 5 73 16 65 16C68 28 72 40 77 51Z" />
      <path fill="currentColor" d="M10 62C9 56 90 44 93 49 94 54 15 68 10 62Z" />
      <g fill="none" stroke="currentColor" strokeWidth="5.5">
        <circle cx="35" cy="79" r="14" />
        <circle cx="69" cy="79" r="14" />
        <path d="M49 77C51 74 53 74 55 77" />
      </g>
    </svg>
  );
}
