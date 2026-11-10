import { Button, Fab, IconButton, Screen, type ScreenProps } from "@polvo/ui";
import { ArrowLeft, Plus } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { useGoBack } from "../lib/back";
import { useIsPhone } from "../lib/viewport";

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
   * when there is no history (a pasted link, a reload).
   */
  back?: string;
  /** `phone`: show back only on a phone (the thread, whose list is beside it on wider screens). */
  backOn?: "always" | "phone";
  /**
   * The screen's one primary action. On a phone it is the floating button; on wider screens a
   * button at the end of the bar. Never pass a second one through `actions`.
   */
  primaryAction?: PrimaryAction;
}

/**
 * Every routed screen starts here: `Screen` from the kit, wired to the router. It decides where
 * back goes, and whether the primary action is a floating button (phone) or a bar button.
 *
 * See docs/design/ux.md, "Screen grammar".
 */
export function PageScaffold({
  title,
  documentTitle,
  back,
  backOn = "always",
  primaryAction,
  actions,
  children,
  ...screen
}: PageScaffoldProps) {
  const phone = useIsPhone();
  const navigate = useNavigate();
  const goBack = useGoBack(back ?? "/");
  const tabTitle = documentTitle ?? (typeof title === "string" ? title : undefined);

  useEffect(() => {
    if (tabTitle) document.title = `${tabTitle} · polvo`;
  }, [tabTitle]);

  const runPrimary = primaryAction
    ? () => {
        if (primaryAction.to !== undefined) void navigate(primaryAction.to);
        else primaryAction.onClick?.();
      }
    : undefined;
  const showBack = back !== undefined && (backOn === "always" || phone);

  return (
    <Screen
      {...screen}
      title={title}
      leading={
        showBack ? <IconButton icon={<ArrowLeft />} aria-label="Back" onClick={goBack} /> : null
      }
      actions={
        actions != null || (primaryAction && !phone) ? (
          <>
            {actions}
            {primaryAction && !phone ? (
              <Button
                variant="primary"
                size="sm"
                leadingIcon={primaryAction.icon ?? <Plus />}
                disabled={primaryAction.disabled}
                onClick={runPrimary}
              >
                {primaryAction.label}
              </Button>
            ) : null}
          </>
        ) : null
      }
      fab={
        primaryAction && phone ? (
          <Fab
            icon={primaryAction.icon ?? <Plus />}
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
