import {
  forwardRef,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type UIEventHandler,
} from "react";

import { cx } from "../../internal/cx.js";

export type ScreenWidth = "reading" | "wide" | "stepped" | "full";

export interface ScreenProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  /** The screen's name, rendered as its `h1` in the bar. */
  title: ReactNode;
  /**
   * Draw the bar (default true). `false`: no bar at all, for a screen whose controls live in the
   * app's own top bar; the title stays as a visually hidden `h1`, so the screen keeps its heading.
   */
  bar?: boolean;
  /** One short muted line under the title in the bar (a status, a count). */
  subtitle?: ReactNode;
  /**
   * A full-width line directly under the bar, for a status that must not share the bar's row with
   * its buttons (the chat's on a narrow phone). Not drawn without a bar.
   */
  belowBar?: ReactNode;
  /** Start of the bar: the back button on any screen that is not a root. */
  leading?: ReactNode;
  /** Before the title: an avatar or an icon. */
  media?: ReactNode;
  /** End of the bar: at most two quiet icon buttons, or one button and a "more" menu. */
  actions?: ReactNode;
  /**
   * Makes the title (with its media and subtitle) one big button: the thread header opens the
   * agent's profile. `label` is the button's accessible name.
   */
  titleAction?: { label: string; onClick: () => void };
  /** One or two muted sentences at the top of the body: what this screen is for. */
  description?: ReactNode;
  /** Pinned under the body: a form's Save bar, the thread's composer. */
  footer?: ReactNode;
  /** A `Fab`, floated over the bottom end of the body. */
  fab?: ReactNode;
  /**
   * Column width of body and footer: `reading` 720px (default), `wide` 960px, `stepped` 720px
   * that grows with the window (820px from 1280px, 960px from 1600px, 1100px from 1920px), `full`
   * edge to edge.
   */
  width?: ScreenWidth;
  /** Body padding. Turn off for a canvas or a scroll that manages its own (default true). */
  padded?: boolean;
  /** The scrolling body element (to keep a thread pinned to its end). */
  bodyRef?: Ref<HTMLDivElement>;
  onBodyScroll?: UIEventHandler<HTMLDivElement>;
  children?: ReactNode;
}

/**
 * One screen: a bar that stays put (back, title, actions), a body that scrolls, and optionally a
 * pinned footer and a floating action. Every routed view is one of these, so headers line up and
 * back always sits in the same place.
 */
export const Screen = forwardRef<HTMLElement, ScreenProps>(function Screen(
  {
    title,
    bar = true,
    subtitle,
    belowBar,
    leading,
    media,
    actions,
    titleAction,
    description,
    footer,
    fab,
    width = "reading",
    padded = true,
    bodyRef,
    onBodyScroll,
    className,
    children,
    ...rest
  },
  ref,
) {
  return (
    <section
      {...rest}
      ref={ref}
      className={cx(
        "polvo-screen",
        `polvo-screen--${width}`,
        !padded && "polvo-screen--flush",
        className,
      )}
    >
      {bar ? (
        <header className="polvo-screen__bar">
          {leading != null ? <div className="polvo-screen__leading">{leading}</div> : null}
          <div
            className={cx(
              "polvo-screen__heading",
              titleAction && "polvo-screen__heading--interactive",
            )}
          >
            {titleAction ? (
              <button
                type="button"
                className="polvo-screen__heading-action"
                aria-label={titleAction.label}
                onClick={titleAction.onClick}
              />
            ) : null}
            {media != null ? <span className="polvo-screen__media">{media}</span> : null}
            <span className="polvo-screen__titles">
              <h1 className="polvo-screen__title">{title}</h1>
              {subtitle != null ? <span className="polvo-screen__subtitle">{subtitle}</span> : null}
            </span>
          </div>
          {actions != null ? <div className="polvo-screen__actions">{actions}</div> : null}
        </header>
      ) : (
        <h1 className="polvo-sr-only">{title}</h1>
      )}
      {bar && belowBar != null ? <div className="polvo-screen__below-bar">{belowBar}</div> : null}
      <div ref={bodyRef} className="polvo-screen__body polvo-scroll" onScroll={onBodyScroll}>
        <div className="polvo-screen__column">
          {description != null ? <p className="polvo-screen__description">{description}</p> : null}
          {children}
        </div>
      </div>
      {fab != null ? <div className="polvo-screen__fab">{fab}</div> : null}
      {footer != null ? (
        <div className="polvo-screen__footer">
          <div className="polvo-screen__column">{footer}</div>
        </div>
      ) : null}
    </section>
  );
});
