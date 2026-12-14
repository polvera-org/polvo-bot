import { CountBadge, Icon, Reorderable } from "@polvo/ui";
import { useRef, type KeyboardEvent } from "react";
import { useHref, useLinkClickHandler, useLocation } from "react-router";

import { useReviewCount } from "../api";
import { useNavPrefs } from "../api/navPrefs";
import { useWaitingElsewhere } from "../lib/waiting";
import { orderPlaces, placeOf, storedAfterMove, type Place } from "./places";

/** The places in the owner's order, and what to call when a screen moves them. */
function useOrderedPlaces() {
  const { sectionOrder, save } = useNavPrefs();
  const places = orderPlaces(sectionOrder);
  const reorder = (ids: string[]) =>
    save({
      sectionOrder: storedAfterMove(
        places,
        places.map((p) => p.id),
        ids,
      ),
    });
  return { places, reorder, pinned: places.filter((p) => p.foot).map((p) => p.id) };
}

/** Where you are, and the counts the places carry. */
function usePlaceCounts() {
  const { pathname } = useLocation();
  const here = placeOf(pathname);
  // Chats counts conversations with something new, not messages: "3 agents want you".
  const waiting = useWaitingElsewhere().count;
  // What waits on the owner: the same number as the sidebar's "needs you" pill.
  const review = useReviewCount();
  const badgeOf = (id: Place["id"]) =>
    id === "chats" && here !== "chats" ? waiting : id === "review" ? review : 0;
  return { here, badgeOf };
}

function StripLink({
  place,
  current,
  stop,
  badge,
  tip,
}: {
  place: Place;
  current: boolean;
  /** The strip's one tab stop. */
  stop: boolean;
  badge: number;
  /** Print the name beside the icon on hover and focus. Off where there is no hover (a phone). */
  tip: boolean;
}) {
  const href = useHref(place.to);
  const onClick = useLinkClickHandler<HTMLAnchorElement>(place.to);
  const review = place.id === "review";
  return (
    <>
      {/* A link drawn as the kit's ghost IconButton: places are addresses, not actions. */}
      <a
        href={href}
        onClick={onClick}
        className="polvo-button polvo-button--ghost polvo-icon-button polvo-icon-button--md strip__item"
        aria-label={
          badge > 0
            ? `${place.label}, ${badge} ${review ? "to review" : "waiting for you"}`
            : place.label
        }
        // the name is printed beside the icon on hover and focus (`[data-tip]::before`)
        data-tip={tip ? place.label : undefined}
        data-place={place.id}
        aria-current={current ? "page" : undefined}
        tabIndex={stop ? 0 : -1}
      >
        <span className="polvo-button__icon" aria-hidden="true">
          <Icon icon={place.icon} size={22} weight={current ? "fill" : "bold"} />
        </span>
        {badge > 0 && review ? (
          <CountBadge count={badge} tone="warning" className="strip__badge" />
        ) : badge > 0 ? (
          <CountBadge dot tone="warning" className="strip__dot" />
        ) : null}
      </a>
    </>
  );
}

/**
 * The places: a strip of icons, Home first and Settings at the foot. On wide screens it is the
 * far left of the window; on a phone (`variant="drawer"`) it is the left of the navigation drawer,
 * the same strip without the hover names. One tab stop: the arrow keys move along it, Home and
 * End jump to its ends.
 */
export function PlaceStrip({
  className,
  variant = "rail",
}: {
  className?: string;
  variant?: "rail" | "drawer";
}) {
  const { here, badgeOf } = usePlaceCounts();
  const nav = useRef<HTMLElement>(null);
  // With no place lit (an unknown path), the first one takes the tab stop.
  const { places, reorder, pinned } = useOrderedPlaces();
  const stop = places.some((p) => p.id === here) ? here : places[0]?.id;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key];
    if (step === undefined) return;
    const links = [...(nav.current?.querySelectorAll<HTMLElement>(".strip__item") ?? [])];
    const at = links.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    event.preventDefault();
    links[Math.max(0, Math.min(links.length - 1, at + step))]?.focus();
  };
  return (
    <nav
      ref={nav}
      aria-label="Main"
      className={["strip", variant === "drawer" && "strip--drawer", className]
        .filter(Boolean)
        .join(" ")}
      onKeyDown={onKeyDown}
    >
      <ul className="strip__items" role="list">
        {/* Space on a place lifts it, the arrows move it, Space drops it; Settings stays last. */}
        <Reorderable
          axis="vertical"
          itemAs="li"
          itemClassName="strip__cell"
          items={places.map((p) => ({ id: p.id, label: p.label }))}
          pinned={pinned}
          onReorder={reorder}
          renderItem={({ id }) => {
            const place = places.find((p) => p.id === id)!;
            return (
              <StripLink
                place={place}
                current={place.id === here}
                stop={place.id === stop}
                badge={badgeOf(place.id)}
                tip={variant === "rail"}
              />
            );
          }}
        />
      </ul>
    </nav>
  );
}
