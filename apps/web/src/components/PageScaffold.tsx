import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { Button, Fab, Icon, Screen, type ScreenProps } from "@polvo/ui";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";

import { useSidebarRoot } from "../layout/sidebarRoot";
import { useGoBack } from "../lib/back";
import { useTabTitle } from "../lib/title";
import { useIsPhone } from "../lib/viewport";
import { BackButton } from "./BackButton";

import "./page-scaffold.css";

/** The one thing you can add or start on this screen. */
export interface PrimaryAction {
  /** Verb + noun: "New agent". */
  label: string;
  /** Default: a plus. */
  icon?: ReactNode;
  /** Where it goes (a route), or… */
  to?: string;
  /** …what it does. */
  onClick?: () => void;
  disabled?: boolean;
}

export interface PageScaffoldProps extends Omit<ScreenProps, "leading" | "fab" | "title"> {
  /** The screen's name. A string also becomes the browser tab title. */
  title: ReactNode;
  /** Name for the browser tab when `title` is not a string. */
  documentTitle?: string;
  /**
   * The parent screen's path. Give it on every screen that is not one of the four roots: it puts
   * the back arrow in the bar. Back returns to where you came from; the parent is where it goes
   * when there is no history (a pasted link, a reload). Where the place's own sidebar is beside
   * the screen and already lists the parent (a section of Settings on a desktop), there is none.
   */
  back?: string;
  /** `phone`: show back only on a phone (the thread, whose list is beside it on wider screens). */
  backOn?: "always" | "phone";
  /**
   * One more control at the start of the bar, after back and before the title: a child's chat puts
   * its "back to the lead's chat" chevron here.
   */
  leading?: ReactNode;
  /**
   * The screen's one primary action. On a phone it is the floating button; on wider screens a
   * button at the end of the bar. Never pass a second one through `actions`.
   */
  primaryAction?: PrimaryAction;
}

/**
 * The browser tab: "Skills · Polvo". The heading, when it is words, is the screen's name for other
 * code too (a live call's screen report); else the tab's name is.
 */
function useScreenNames(title: ReactNode, documentTitle: string | undefined) {
  const words = typeof title === "string" ? title : "";
  const tabName = (documentTitle ?? words) || undefined;
  useTabTitle(tabName, words.trim() ? words : tabName);
}

/** The start of the bar: back, then the screen's own control. Nothing at all when both are absent. */
function barStart(back: ReactNode, extra: ReactNode): ReactNode {
  if (back == null && extra == null) return null;
  return (
    <>
      {back}
      {extra}
    </>
  );
}

/**
 * Every routed screen starts here:`Screen` from the kit, wired to the router. It decides where
 * back goes, and whether the primary action is a floating button (phone) or a bar button.
 *
 * See docs/design/ux.md, "Screen grammar".
 */
export function PageScaffold({
  title,
  documentTitle,
  back,
  backOn = "always",
  leading,
  primaryAction,
  actions,
  children,
  ...screen
}: PageScaffoldProps) {
  const phone = useIsPhone();
  const navigate = useNavigate();
  const goBack = useGoBack(back ?? "/");
  useScreenNames(title, documentTitle);

  const runPrimary = primaryAction
    ? () => {
        if (primaryAction.to !== undefined) void navigate(primaryAction.to);
        else primaryAction.onClick?.();
      }
    : undefined;
  // The sidebar beside the page already shows the list back would lead to.
  const listed = useSidebarRoot();
  const showBack = back !== undefined && back !== listed && (backOn === "always" || phone);

  return (
    <Screen
      {...screen}
      title={title}
      leading={barStart(showBack ? <BackButton onClick={goBack} /> : null, leading)}
      actions={
        actions != null || (primaryAction && !phone) ? (
          <>
            {actions}
            {primaryAction && !phone ? (
              <Button
                variant="primary"
                size="sm"
                className="page-primary"
                // The label may be cut short with an ellipsis (page-scaffold.css): the full text
                // shows on hover.
                title={primaryAction.label}
                leadingIcon={primaryAction.icon ?? <Icon icon={PlusIcon} />}
                disabled={primaryAction.disabled}
                onClick={runPrimary}
              >
                <span className="page-primary__label">{primaryAction.label}</span>
              </Button>
            ) : null}
          </>
        ) : null
      }
      fab={
        primaryAction && phone ? (
          <Fab
            icon={primaryAction.icon ?? <Icon icon={PlusIcon} />}
            label={primaryAction.label}
            disabled={primaryAction.disabled}
            onClick={runPrimary}
          />
        ) : null
      }
    >
      {children}
    </Screen>
  );
}
