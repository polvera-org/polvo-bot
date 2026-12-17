import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { Button, Fab, Icon, Screen, type ScreenProps } from "@polvo/ui";
import type { ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { MenuButton } from "../layout/MenuButton";
import { useNavDrawer } from "../layout/navDrawerContext";
import { BarContext } from "../layout/barSlot";
import { usePane } from "../layout/panes/paneContext";
import { isRoot, placeOf } from "../layout/places";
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
   * The parent screen's path. Give it on every screen that is not a place's root: it puts the
   * back arrow in the bar. Back is "up": it goes to this screen (popping when it is the entry
   * behind, else replacing), never replaying history (`useGoBack`). Where the place's own sidebar
   * is beside the screen and already lists the parent (a section of Settings on a desktop), there
   * is none; nor on a phone's root screens, where the menu is the way across.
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
  /**
   * The column's width. Default: `stepped` on every page of the Settings place (its sections,
   * agents, skills, team, plugins), which widens with the window so lists and grids use a big
   * screen; `reading` everywhere else. A page that gives one keeps it.
   */
  width?: ScreenProps["width"];
}

/**
 * The browser tab: "Skills · Polvo". The heading, when it is words, is the screen's name for other
 * code too (a live call's screen report); else the tab's name is. A screen that does not `speak`
 * (a pane that is not the active one) names nothing.
 */
function useScreenNames(title: ReactNode, documentTitle: string | undefined, speaks: boolean) {
  const words = typeof title === "string" && speaks ? title : "";
  const tabName = speaks ? (documentTitle ?? words) || undefined : undefined;
  useTabTitle(tabName, words.trim() ? words : tabName);
}

/**
 * In a pane, only the active one names the browser tab and the live call's screen (`speaks`); the
 * bar is the pane host's header once the tab holds more than one pane.
 */
function usePaneChrome(bar: boolean | undefined): {
  speaks: boolean;
  bar: boolean | undefined;
  /** In a group: the bar's controls go to the top bar instead (while the pane is active). */
  lifted: boolean;
} {
  const pane = usePane();
  const grouped = pane?.grouped === true;
  // A screen that draws no bar of its own here (a chat on a wide screen) has nothing to lift.
  return {
    speaks: pane === null || pane.active,
    bar: grouped ? false : bar,
    lifted: grouped && bar !== false,
  };
}

/**
 * The start of the bar: the phone's menu, back, then the screen's own control. Nothing at all
 * when all are absent.
 */
function barStart(menu: ReactNode, back: ReactNode, extra: ReactNode): ReactNode {
  if (menu == null && back == null && extra == null) return null;
  return (
    <>
      {menu}
      {back}
      {extra}
    </>
  );
}

/** The bar's controls: the screen's own, then its primary action as a button (wide screens). */
function barActionsOf(
  actions: ReactNode,
  primaryAction: PrimaryAction | undefined,
  phone: boolean,
  runPrimary: (() => void) | undefined,
): ReactNode {
  return actions != null || (primaryAction && !phone) ? (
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
  ) : null;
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
  width,
  className,
  children,
  ...screen
}: PageScaffoldProps) {
  const phone = useIsPhone();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // On a phone every screen opens the navigation drawer from its bar; its roots have no back.
  const drawer = useNavDrawer();
  const goBack = useGoBack(back ?? "/");
  const pane = usePaneChrome(screen.bar);
  useScreenNames(title, documentTitle, pane.speaks);

  const runPrimary = primaryAction
    ? () => {
        if (primaryAction.to !== undefined) void navigate(primaryAction.to);
        else primaryAction.onClick?.();
      }
    : undefined;
  // The sidebar beside the page already shows the list back would lead to.
  const listed = useSidebarRoot();
  const showBack =
    back !== undefined &&
    back !== listed &&
    (backOn === "always" || phone) &&
    !(drawer && isRoot(pathname));
  // A page of Settings takes the growing column, and keeps its form fields at reading width
  // (`page-settings` in page-scaffold.css) while its lists and grids use the room.
  const settingsColumn = width === undefined && placeOf(pathname) === "settings";

  const barActions = barActionsOf(actions, primaryAction, phone, runPrimary);

  return (
    <Screen
      {...screen}
      width={width ?? (settingsColumn ? "stepped" : "reading")}
      className={
        [className, settingsColumn && "page-settings"].filter(Boolean).join(" ") || undefined
      }
      bar={pane.bar}
      title={title}
      leading={barStart(
        drawer ? <MenuButton /> : null,
        showBack ? <BackButton onClick={goBack} /> : null,
        leading,
      )}
      actions={pane.lifted ? null : barActions}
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
      {/* In a group the pane header stands for the bar: the screen's own controls go to the top
          bar's end while its pane is the active one (multiplexing blueprint Q16 a). */}
      {pane.lifted && barActions ? <BarContext>{barActions}</BarContext> : null}
      {children}
    </Screen>
  );
}
