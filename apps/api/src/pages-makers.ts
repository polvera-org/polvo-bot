// Which agent made each version of a page: the run that deployed it knows its agent, and the
// agent has one thread. Handed to the pages routes so the screens can link to that chat.
import { findPageMakers } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import type { PageMaker } from "@polvo/pages";

export function pageMakers(space: SpaceRef, runIds: string[]): Promise<Map<string, PageMaker>> {
  return findPageMakers(space, runIds);
}
