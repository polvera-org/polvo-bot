import { ArrowLeftIcon } from "@phosphor-icons/react/dist/csr/ArrowLeft";
import { CountBadge, Icon, IconButton } from "@polvo/ui";
import { useMatches } from "react-router";

import { useNavDrawer } from "../layout/navDrawerContext";
import { useViewport } from "../lib/viewport";
import { useWaitingElsewhere } from "../lib/waiting";

import "./back-button.css";

const wantsFocus = (handle: unknown): boolean =>
  typeof handle === "object" && handle !== null && (handle as { focus?: boolean }).focus === true;

/**
 * The back arrow of a screen ("up", `useGoBack`). Where the chat list is not on screen and there
 * is no menu button to carry the count (a tablet screen that took the whole width) it also carries
 * the number of chats that want the owner, the way a messenger's back arrow does: an agent that
 * needs an OK is never out of sight. Lime when one of them is a question, the quiet count when it
 * is only something new to read. On a phone the count is on the menu button instead (`MenuButton`).
 */
export function BackButton({ onClick }: { onClick: () => void }) {
  const viewport = useViewport();
  const focus = useMatches().some((m) => wantsFocus(m.handle));
  const { count, asking } = useWaitingElsewhere();
  const menu = useNavDrawer() !== null;
  const listHidden = viewport === "phone" || (viewport === "tablet" && focus);
  const shown = listHidden && !menu ? count : 0;
  const what = `${shown} ${shown === 1 ? "chat" : "chats"} waiting for you`;
  return (
    <span className="back-button">
      <IconButton icon={<Icon icon={ArrowLeftIcon} />} aria-label="Back" onClick={onClick} />
      {shown > 0 ? (
        <CountBadge
          className="back-button__count"
          count={shown}
          tone={asking ? "warning" : "accent"}
          label={what}
          data-testid="back-waiting"
        />
      ) : null}
    </span>
  );
}
