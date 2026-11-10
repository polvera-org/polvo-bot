import { Avatar, Button, Popover } from "@polvo/ui";

import { useMe } from "../api";
import { initialsOf } from "./initials";

/**
 * Sidebar account row: who is signed in. v1 has a single owner signed in by the host, so there
 * is no sign-out here.
 */
export function UserMenu() {
  const me = useMe().data;
  if (!me) return null;

  return (
    <Popover
      placement="top-start"
      aria-label="Account"
      trigger={({ ref, ...props }) => (
        <Button ref={ref} {...props} variant="ghost" className="user-trigger" title={me.name}>
          <Avatar initials={initialsOf(me.name)} size="sm" />
          <span className="nav-label">{me.name}</span>
        </Button>
      )}
    >
      {() => (
        <div className="user-menu">
          <div className="user-menu__who">
            <strong>{me.name}</strong>
            <span className="text-muted">{me.email}</span>
          </div>
        </div>
      )}
    </Popover>
  );
}
