import { Avatar, Button, Dialog } from "@polvo/ui";
import { Settings as SettingsIcon, SquarePen } from "lucide-react";
import { NavLink, useNavigate } from "react-router";

import { useMe } from "../api";
import { NAV } from "./nav";
import { RecentChats } from "./RecentChats";
import { SpaceSwitcher } from "./SpaceSwitcher";
import { ThemeToggle } from "./ThemeToggle";

/** Phone "More" tab: space switcher, the places not in the tab bar, recent chats, settings. */
export function MoreSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const me = useMe().data;

  return (
    <Dialog open={open} onClose={onClose} title="More" className="more-sheet">
      <div className="more-sheet__body">
        <SpaceSwitcher />
        <Button
          leadingIcon={<SquarePen />}
          onClick={() => {
            onClose();
            void navigate("/");
          }}
        >
          New chat
        </Button>
        <nav aria-label="More places">
          {NAV.filter((n) => !n.primary).map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className="nav-item" onClick={onClose}>
              <Icon size={18} aria-hidden />
              <span>{label}</span>
            </NavLink>
          ))}
          <NavLink to="/settings" className="nav-item" onClick={onClose}>
            <SettingsIcon size={18} aria-hidden />
            <span>Settings</span>
          </NavLink>
        </nav>
        <RecentChats onNavigate={onClose} />
        {me ? (
          <div className="more-sheet__account">
            <Avatar name={me.name} size="md" />
            <div className="user-menu__who">
              <strong>{me.name}</strong>
              <span className="text-muted">{me.email}</span>
            </div>
            <ThemeToggle />
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
