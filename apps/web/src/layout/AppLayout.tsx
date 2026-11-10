import { AgentAvatar, Button, IconButton } from "@polvo/ui";
import { ArrowLeft, Ellipsis, Settings as SettingsIcon, SquarePen } from "lucide-react";
import { useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";

import { useSession } from "../api";
import { useAgentLook } from "../lib/agents";
import { useActiveSpace } from "../state/useActiveSpace";
import { MoreSheet } from "./MoreSheet";
import { NAV, sectionTitle, threadId, UNTITLED_CHAT } from "./nav";
import { RecentChats } from "./RecentChats";
import { SpaceSwitcher } from "./SpaceSwitcher";
import { ThemeToggle } from "./ThemeToggle";
import { UserMenu } from "./UserMenu";

/**
 * App frame. ≥ 1024: sidebar with labels; 768–1023: icon rail; < 768: top bar and a bottom tab
 * bar with a "More" sheet. Which one shows is pure CSS; both are always rendered.
 */
export function AppLayout() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [more, setMore] = useState(false);
  const sessionId = threadId(pathname);
  const onChat = pathname === "/" || sessionId !== undefined;

  const cls = ["app", onChat && "app--chat", sessionId && "app--thread"].filter(Boolean).join(" ");

  return (
    <div className={cls}>
      <aside className="app__sidebar" aria-label="Sidebar">
        <div className="sidebar__space">
          <SpaceSwitcher />
        </div>
        <Button
          className="sidebar__new"
          leadingIcon={<SquarePen />}
          aria-label="New chat"
          title="New chat"
          onClick={() => void navigate("/")}
        >
          <span className="nav-label">New chat</span>
        </Button>
        <div className="sidebar__scroll polvo-scroll">
          <nav aria-label="Main" className="sidebar__nav">
            {NAV.map(({ to, label, icon: Icon, end }) => (
              <NavLink
                key={to}
                to={to}
                end={end ?? false}
                className="nav-item"
                aria-label={label}
                title={label}
              >
                <Icon size={18} aria-hidden />
                <span className="nav-label">{label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="sidebar__recent">
            <RecentChats />
          </div>
        </div>
        <div className="sidebar__foot">
          <NavLink to="/settings" className="nav-item" aria-label="Settings" title="Settings">
            <SettingsIcon size={18} aria-hidden />
            <span className="nav-label">Settings</span>
          </NavLink>
          <ThemeToggle />
          <UserMenu />
        </div>
      </aside>

      <div className="app__main">
        <TopBar sessionId={sessionId} pathname={pathname} />
        <main className="app__content polvo-scroll">
          <Outlet />
        </main>
        <nav aria-label="Bottom navigation" className="app__tabbar">
          {NAV.filter((n) => n.primary).map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end ?? false} className="tab-item">
              <Icon size={20} aria-hidden />
              <span>{label}</span>
            </NavLink>
          ))}
          <Button
            variant="ghost"
            className="tab-item"
            aria-haspopup="dialog"
            aria-expanded={more}
            onClick={() => setMore(true)}
          >
            <Ellipsis size={20} aria-hidden />
            <span>More</span>
          </Button>
        </nav>
      </div>
      <MoreSheet open={more} onClose={() => setMore(false)} />
    </div>
  );
}

/** Phone only (CSS): page or chat title on the left, new chat on the right in a thread. */
function TopBar({ sessionId, pathname }: { sessionId: string | undefined; pathname: string }) {
  const navigate = useNavigate();
  const { space } = useActiveSpace();
  const detail = useSession(sessionId ?? "");
  const title = sessionId
    ? detail.data?.session.title || UNTITLED_CHAT
    : (sectionTitle(pathname) ?? space?.name ?? "Chat");

  return (
    <header className="app__topbar">
      {sessionId ? (
        <IconButton
          icon={<ArrowLeft />}
          aria-label="Back to chat"
          onClick={() => void navigate("/")}
        />
      ) : null}
      {sessionId && detail.data ? <ThreadAgent agentId={detail.data.session.agentId} /> : null}
      <span className="app__topbar-title">{title}</span>
      {sessionId ? (
        <IconButton
          icon={<SquarePen />}
          aria-label="New chat"
          className="app__topbar-action"
          onClick={() => void navigate("/")}
        />
      ) : null}
    </header>
  );
}

function ThreadAgent({ agentId }: { agentId: string }) {
  const agent = useAgentLook()(agentId);
  return (
    <AgentAvatar seed={agent.seed} name={agent.name} size="sm" className="app__topbar-agent" />
  );
}
