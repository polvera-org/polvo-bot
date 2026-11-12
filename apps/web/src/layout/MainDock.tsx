import { Dock, DockItem, Icon } from "@polvo/ui";
import { useHref, useLinkClickHandler, useLocation } from "react-router";

import { useReview } from "../api";
import { useWaitingElsewhere } from "../lib/waiting";
import { placeOf, PLACES, type Place } from "./places";

function PlaceLink({
  place,
  current,
  badge,
  badgeLabel,
}: {
  place: Place;
  current: boolean;
  badge: number;
  badgeLabel: string;
}) {
  const href = useHref(place.to);
  const onClick = useLinkClickHandler<HTMLAnchorElement>(place.to);
  return (
    <DockItem
      label={place.label}
      // The place you are in is the filled one; the others are drawn in line.
      icon={<Icon icon={place.icon} size={22} weight={current ? "fill" : "bold"} />}
      href={href}
      onClick={onClick}
      current={current}
      badge={badge}
      badgeLabel={badgeLabel}
      // Review's count is lime: every item in it waits on the owner.
      {...(place.id === "review" ? { className: "dock-item--needs" } : {})}
    />
  );
}

/** The places. Foot of the chat list on wide screens; bottom bar of the root screens on a phone. */
export function MainDock({ className }: { className?: string }) {
  const { pathname } = useLocation();
  const here = placeOf(pathname);
  // Chats counts conversations with something new, not messages: "3 agents want you".
  const waiting = useWaitingElsewhere().count;
  const review = useReview().data?.open ?? 0;
  const badgeOf = (id: Place["id"]) =>
    id === "chats" && here !== "chats" ? waiting : id === "review" ? review : 0;
  return (
    <Dock className={className}>
      {PLACES.map((place) => (
        <PlaceLink
          key={place.id}
          place={place}
          current={place.id === here}
          badge={badgeOf(place.id)}
          badgeLabel={place.id === "review" ? "to review" : "waiting for you"}
        />
      ))}
    </Dock>
  );
}
