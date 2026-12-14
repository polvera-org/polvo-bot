import { ListIcon } from "@phosphor-icons/react/dist/csr/List";
import { CountBadge, Icon, IconButton } from "@polvo/ui";

import "../components/back-button.css";
import { useWaitingElsewhere } from "../lib/waiting";
import { useNavDrawer } from "./navDrawerContext";

/**
 * The hamburger: opens the navigation drawer. On every phone screen; renders nothing elsewhere.
 * It carries the count of chats waiting for the owner (the drawer is where the chats are), the way
 * the back arrow does where there is no phone drawer.
 */
export function MenuButton() {
  const drawer = useNavDrawer();
  const { count, asking } = useWaitingElsewhere();
  if (!drawer) return null;
  const what = `${count} ${count === 1 ? "chat" : "chats"} waiting for you`;
  return (
    <span className="back-button">
      <IconButton
        icon={<Icon icon={ListIcon} />}
        aria-label={count > 0 ? `Open navigation, ${what}` : "Open navigation"}
        aria-expanded={drawer.isOpen}
        aria-controls={drawer.id}
        aria-haspopup="dialog"
        onClick={drawer.open}
      />
      {count > 0 ? (
        <CountBadge
          className="back-button__count"
          count={count}
          tone={asking ? "warning" : "accent"}
          label={what}
          data-testid="menu-waiting"
        />
      ) : null}
    </span>
  );
}
