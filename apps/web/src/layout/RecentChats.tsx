import { Link, NavLink } from "react-router";

import { useSessions } from "../api";
import { UNTITLED_CHAT } from "./nav";

const LIMIT = 10;

/** Last sessions as one-line links; the open one is highlighted. Hidden when there are none. */
export function RecentChats({ onNavigate }: { onNavigate?: () => void }) {
  const sessions = (useSessions().data ?? []).filter((s) => s.parentSessionId === null);
  if (sessions.length === 0) return null;
  return (
    <nav className="recent" aria-label="Recent chats">
      <h2 className="recent__title">Recent chats</h2>
      <ul className="recent__list">
        {sessions.slice(0, LIMIT).map((s) => {
          const title = s.title || UNTITLED_CHAT;
          return (
            <li key={s.id}>
              <NavLink
                to={`/chat/${s.id}`}
                className="recent__item"
                title={title}
                onClick={onNavigate}
              >
                {title}
              </NavLink>
            </li>
          );
        })}
      </ul>
      <Link to="/chats" className="recent__all" onClick={onNavigate}>
        See all chats
      </Link>
    </nav>
  );
}
