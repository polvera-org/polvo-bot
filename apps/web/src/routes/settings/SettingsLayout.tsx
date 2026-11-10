import { FolderGit2, KeyRound, SlidersHorizontal, type LucideIcon } from "lucide-react";
import { NavLink, Outlet } from "react-router";

import "./settings.css";

const SECTIONS: { to: string; label: string; icon: LucideIcon }[] = [
  { to: "general", label: "General", icon: SlidersHorizontal },
  { to: "workspaces", label: "Workspaces", icon: FolderGit2 },
  { to: "credentials", label: "Credentials", icon: KeyRound },
];

/** Route `/settings/*`: section links on the left, the section on the right. */
export function SettingsLayout() {
  return (
    <div className="settings">
      <nav className="settings__nav polvo-scroll" aria-label="Settings">
        <p className="settings__overline">Settings</p>
        {SECTIONS.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className="settings__link">
            <Icon size={16} aria-hidden />
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="settings__body">
        <Outlet />
      </div>
    </div>
  );
}
