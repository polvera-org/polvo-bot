import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { Icon } from "@polvo/ui";
import type { ReactNode } from "react";

import "./moment.css";

/**
 * The full-screen moment after something was made: who or what it is, one line, and the obvious
 * next step. It covers the screen for a beat ("Meet Scribe", "Fact check is saved"), then the
 * owner is where they wanted to be. The mark pops in once; under reduced motion it just appears.
 */
export function Moment({
  label,
  mark,
  title,
  line,
  action,
  more,
  children,
}: {
  /** Spoken name of the moment: "Meet Scribe". */
  label: string;
  /** An avatar. Omit for a tick. */
  mark?: ReactNode;
  title: ReactNode;
  line?: ReactNode;
  /** The one next step, as a primary button. Give it `autoFocus`. */
  action: ReactNode;
  /** Quieter ways on, under the main one. */
  more?: ReactNode;
  /** Sheets the moment opens. */
  children?: ReactNode;
}) {
  return (
    <div className="moment" role="dialog" aria-modal="true" aria-label={label}>
      <div className="moment__body">
        <div className="moment__mark">
          {mark ?? (
            // Done is ink with a check: one solid disc, no tint behind it.
            <span className="moment__tick" aria-hidden>
              <Icon icon={CheckIcon} size={36} />
            </span>
          )}
        </div>
        <h2 className="moment__title">{title}</h2>
        {line ? <p className="moment__line">{line}</p> : null}
        {action}
        {more ? <div className="moment__more">{more}</div> : null}
      </div>
      {children}
    </div>
  );
}
