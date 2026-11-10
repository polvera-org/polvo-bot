import { AgentAvatar, Badge } from "@polvo/ui";
import { ChevronRight, Globe } from "lucide-react";
import { Link } from "react-router";

import type { Agent, Page } from "../../api";
import { agentSeed } from "../../lib/agents";
import { relativeDay } from "../../lib/dates";
import { shortAddress, stateOf } from "./lib";

/**
 * One page in the list. Live pages are told from the rest three ways, none of them colour alone:
 * the word "Live", their address under the name, and a filled tile.
 */
export function PageRow({
  page,
  maker,
  waiting,
}: {
  page: Page;
  maker: Agent | null;
  /** The owner has an open question about publishing this page. */
  waiting: boolean;
}) {
  const state = stateOf(page);
  const live = state === "live" || state === "live-newer";
  const note = waiting
    ? "Waiting for your OK"
    : state === "live-newer"
      ? `Version ${page.latestVersion} is waiting`
      : null;
  return (
    <Link
      to={`/pages/${encodeURIComponent(page.name)}`}
      className="pg-row"
      data-state={state}
      data-testid="page-row"
    >
      <span className={`pg-glyph${live ? " pg-glyph--live" : ""}`} aria-hidden="true">
        <Globe />
      </span>
      <span className="pg-row__text">
        <span className="pg-row__name">{page.title}</span>
        <span className="pg-row__state">
          {state === "live" || state === "live-newer" ? (
            <Badge variant="success" dot>
              Live
            </Badge>
          ) : state === "offline" ? (
            <Badge dot>Taken down</Badge>
          ) : (
            <Badge dot>Not published yet</Badge>
          )}
          {note ? (
            <span className={`pg-row__note${waiting ? " pg-row__note--ask" : ""}`}>{note}</span>
          ) : null}
        </span>
        {live && page.liveUrl ? (
          <span className="pg-row__address">{shortAddress(page.liveUrl)}</span>
        ) : null}
        <span className="pg-row__meta">
          {maker ? (
            <>
              <AgentAvatar seed={agentSeed(maker)} size="xs" />
              <span>{maker.name}</span>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span>Changed {relativeDay(page.updatedAt).toLowerCase()}</span>
        </span>
      </span>
      <ChevronRight className="pg-row__chev" aria-hidden="true" />
    </Link>
  );
}
