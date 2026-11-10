import { Dock, DockItem } from "@polvo/ui";
import { useHref, useLinkClickHandler, useLocation } from "react-router";

import { useThreads } from "../api";
import { placeOf, PLACES, type Place } from "./places";

function PlaceLink({ place, current, badge }: { place: Place; current: boolean; badge: number }) {
  const href = useHref(place.to);
  const onClick = useLinkClickHandler<HTMLAnchorElement>(place.to);
  const Icon = place.icon;
  return (
    <DockItem
      label={place.label}
      icon={<Icon />}
      href={href}
      onClick={onClick}
      current={current}
      badge={badge}
      badgeLabel="waiting for you"
    />
  );
}

/** The four places. Foot of the chat list on wide screens; bottom bar of the root screens on a phone. */
export function MainDock({ className }: { className?: string }) {
  const { pathname } = useLocation();
  const here = placeOf(pathname);
  const threads = useThreads().data ?? [];
  // Chats counts conversations with something new, not messages: "3 agents want you".
  const waiting = threads.filter((t) => t.unreadCount > 0 || t.state === "waiting_approval").length;
  return (
    <Dock className={className}>
      {PLACES.map((place) => (
        <PlaceLink
          key={place.id}
          place={place}
          current={place.id === here}
          badge={place.id === "chats" && here !== "chats" ? waiting : 0}
        />
      ))}
    </Dock>
  );
}
