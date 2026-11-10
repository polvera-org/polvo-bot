import type { HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

export interface FaqItem {
  question: string;
  /** Plain text; a blank line starts a new paragraph. */
  answer: string;
}

export interface FAQProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  items: ReadonlyArray<FaqItem>;
}

/** Questions and answers as disclosures (`<details>`): keyboard-operable and script-free. */
export function FAQ({ items, className, ...rest }: FAQProps) {
  return (
    <div {...rest} className={cx("polvo-site-faq", className)}>
      {items.map((item, i) => (
        <details key={`${item.question}-${i}`} className="polvo-site-faq__item">
          <summary className="polvo-site-faq__question">{item.question}</summary>
          <div className="polvo-site-faq__answer">
            {item.answer
              .split(/\n{2,}/)
              .filter((p) => p.trim() !== "")
              .map((p, j) => (
                <p key={j}>{p.trim()}</p>
              ))}
          </div>
        </details>
      ))}
    </div>
  );
}
