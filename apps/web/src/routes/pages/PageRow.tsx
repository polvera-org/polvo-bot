import { CaretRightIcon } from "@phosphor-icons/react/dist/csr/CaretRight";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { AgentAvatar, Badge, Icon } from "@polvo/ui";
import { Link } from "react-router";

import type { Agent, Page } from "../../api";
import { agentSeed } from "../../lib/agents";
import { relativeDay } from "../../lib/dates";
import { shortAddress, stateOf } from "./lib";

/**
 * One page in the list, printed on the page: the agent that made it, the page's name, and whether
 * it is live. Live pages are told from the rest by words, never colour alone: the word "Live" and
 * their address under the name. When a publish waits for the owner, the agent says so too.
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
      <span className="pg-row__who" aria-hidden="true">
        {maker ? (
          <AgentAvatar seed={agentSeed(maker)} size={44} state={waiting ? "needs-you" : "idle"} />
        ) : (
          <Icon icon={GlobeIcon} size={24} />
        )}
      </span>
      <span className="pg-row__text">
        <span className="pg-row__name">{page.title}</span>
        <span className="pg-row__state">
          {live ? (
            <Badge variant="success" dot>
              Live
            </Badge>
          ) : state === "offline" ? (
            <Badge dot>Taken down</Badge>
          ) : (
            <Badge dot>Not published yet</Badge>
          )}
          {note ? (
            <span className={waiting ? "pg-needs" : "pg-row__note"}>
              {waiting ? <Icon icon={HandPalmIcon} size={14} /> : null}
              {note}
            </span>
          ) : null}
        </span>
        {live && page.liveUrl ? (
          <span className="pg-row__address">{shortAddress(page.liveUrl)}</span>
        ) : null}
        <span className="pg-row__meta">
          {maker ? (
            <>
              <span>{maker.name}</span>
              <span aria-hidden="true">·</span>
            </>
          ) : null}
          <span>Changed {relativeDay(page.updatedAt).toLowerCase()}</span>
        </span>
      </span>
      <Icon icon={CaretRightIcon} className="pg-row__chev" />
    </Link>
  );
}
