import { AgentAvatar } from "@polvo/ui";
import { forwardRef, useEffect, type ComponentProps, type ReactNode } from "react";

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
 * An octopus saying something: the step's question as a message from an agent, the way the app
 * talks everywhere else. The title is the screen's one `h1`.
 */
export const Guide = forwardRef<
  HTMLHeadingElement,
  {
    seed: string;
    title: ReactNode;
    children?: ReactNode;
    /** `key` changes per step so the bubble arrives like a new message. */
    avatar?: Partial<ComponentProps<typeof AgentAvatar>>;
  }
>(function Guide({ seed, title, children, avatar }, ref) {
  return (
    <div className="auth-guide">
      <AgentAvatar seed={seed} size={72} animated {...avatar} className="auth-guide__avatar" />
      <div className="auth-guide__bubble">
        <h1 ref={ref} tabIndex={-1} className="auth-guide__title">
          {title}
        </h1>
        {children ? <div className="auth-guide__lead">{children}</div> : null}
      </div>
    </div>
  );
});
