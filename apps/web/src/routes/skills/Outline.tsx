import type { RefObject } from "react";

import type { Heading } from "./lib";

/** Jump around a long page. Finds the heading in the rendered page by its position, then its words. */
export function Outline({
  headings,
  pageRef,
}: {
  headings: Heading[];
  pageRef: RefObject<HTMLElement | null>;
}) {
  const jump = (i: number) => {
    // The page is rendered one heading level down (its "#" is an h2), so look one level further.
    const found = Array.from(
      pageRef.current?.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5") ?? [],
    );
    const want = headings[i]!.text;
    const el =
      found[i]?.textContent?.trim() === want
        ? found[i]
        : found.find((h) => h.textContent?.trim() === want);
    if (!el) return;
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
  };
  return (
    <nav className="skill-outline" aria-label="On this page">
      <h2 className="skill-side__title">On this page</h2>
      <ol className="skill-outline__list">
        {headings.map((h, i) => (
          <li key={`${i}-${h.text}`} style={{ paddingInlineStart: `${(h.level - 1) * 0.75}rem` }}>
            <button type="button" className="skill-outline__link" onClick={() => jump(i)}>
              {h.text}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
