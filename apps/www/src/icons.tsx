/* The few line icons the page needs, drawn on a 20 px grid in the text colour. Decorative. */

const PATHS = {
  check: "M4 10.5l3.5 3.5L16 5.5",
  cross: "M5 5l10 10M15 5L5 15",
  hand: "M10 3v8M10 15.5v.5",
  send: "M4 10h11M11 5l5 5-5 5",
  open: "M7 13l6-6M8 7h5v5",
  pause: "M7 5v10M13 5v10",
  play: "M7 5l8 5-8 5z",
  clock: "M10 6v4l2.5 2M10 3a7 7 0 100 14 7 7 0 000-14z",
  bolt: "M11 3l-5 8h4l-1 6 5-8h-4z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 20 20"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
