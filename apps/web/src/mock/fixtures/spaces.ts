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
    id: SPACE.caci,
    name: "CACI",
    slug: "caci",
    shortId: "caci",
    role: "owner",
    createdAt: ago(90),
  },
  {
    id: SPACE.muse,
    name: "Muse",
    slug: "muse",
    shortId: "muse",
    role: "owner",
    createdAt: ago(30),
  },
];
