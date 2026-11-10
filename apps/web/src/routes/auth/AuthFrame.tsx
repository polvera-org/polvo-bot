import { Polvera, type PolveraCue } from "@polvo/ui";
import { forwardRef, useEffect, type ReactNode } from "react";

import "./auth.css";

/**
 * The page around first run and sign-in: outside the app frame (no chat list, no dock), one
 * calm column on the paper. `top` sits on the bar beside the name (the progress, on first run).
 */
export function AuthFrame({
  tabTitle,
  top,
  children,
}: {
  tabTitle: string;
  top?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${tabTitle} · polvo`;
  }, [tabTitle]);
  return (
    <main className="auth-frame polvo-scroll">
      <div className="auth-frame__column">
        <div className="auth-frame__bar">
          <span className="auth-frame__name">polvo</span>
          {top}
        </div>
        {children}
      </div>
    </main>
  );
}

/**
 * polvera hosting a step: the teacher octopus (hat, glasses) and the step's question printed
 * big beside it. `hero`: polvera large and centred, for the welcome. `companion`: smaller, beside
 * the question. The title is the screen's one `h1`; it takes focus when a step without fields
 * opens, so it is focusable from script only and never shows a ring (it isn't a control).
 * `guest`: someone polvera introduces (the main agent's face, once it has one). polvera stays
 * mounted across steps (it only changes size); a new `wordsKey` makes the words arrive afresh.
 */
export const Host = forwardRef<
  HTMLHeadingElement,
  {
    title: ReactNode;
    /** One short line under the title. */
    lead?: ReactNode;
    size?: "hero" | "companion";
    cue?: PolveraCue | null;
    guest?: ReactNode;
    wordsKey?: string;
  }
>(function Host({ title, lead, size = "companion", cue, guest, wordsKey }, ref) {
  return (
    <header className="auth-host" data-size={size}>
      <div className="auth-host__cast">
        <Polvera className="auth-host__polvera" cue={cue} />
        {guest ? (
          <span key={wordsKey} className="auth-host__guest">
            {guest}
          </span>
        ) : null}
      </div>
      <div key={wordsKey} className="auth-host__words">
        <h1 ref={ref} tabIndex={-1} className="auth-title">
          {title}
        </h1>
        {lead ? <div className="auth-lead">{lead}</div> : null}
      </div>
    </header>
  );
});
