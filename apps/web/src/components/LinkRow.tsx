import { NavRow, type NavRowProps } from "@polvo/ui";
import { useHref, useLinkClickHandler } from "react-router";

export interface LinkRowProps extends Omit<NavRowProps, "href" | "onClick"> {
  /** A route path. */
  to: string;
}

/** `NavRow` that navigates inside the app (no page load). Use it for every row that goes somewhere. */
export function LinkRow({ to, ...row }: LinkRowProps) {
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLElement>(to);
  return <NavRow {...row} href={href} onClick={onClick} />;
}
