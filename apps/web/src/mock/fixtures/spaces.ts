import type { SpaceRow } from "../types";
import { ago, SPACE } from "./ids";

export const spaces = (): SpaceRow[] => [
  {
    id: SPACE.caci,
    name: "CACI",
    slug: "caci",
    shortId: "caci",
    role: "owner",
    createdAt: ago(90),
  },
  {
    id: SPACE.polvera,
    name: "polvera",
    slug: "polvera",
    shortId: "polv",
    role: "owner",
    createdAt: ago(60),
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
