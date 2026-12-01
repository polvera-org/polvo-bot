import type { SpaceRow } from "../types";
import { ago, SPACE } from "./ids";

/** Oldest first. polvera opens first: its chat list shows every thread state. */
export const spaces = (): SpaceRow[] => [
  {
    id: SPACE.polvera,
    name: "polvera",
    slug: "polvera",
    shortId: "polv",
    role: "owner",
    createdAt: ago(120),
  },
  {
    id: SPACE.cobu,
    name: "COBU",
    slug: "cobu",
    shortId: "cobu",
    role: "owner",
    createdAt: ago(90),
  },
  {
    id: SPACE.mavu,
    name: "Mavu",
    slug: "mavu",
    shortId: "mavu",
    role: "owner",
    createdAt: ago(30),
  },
];
