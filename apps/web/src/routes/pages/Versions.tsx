import { WarningIcon } from "@phosphor-icons/react/dist/csr/Warning";
import { AgentAvatar, Badge, Banner, Button, Icon, RowGroup } from "@polvo/ui";
import { Link } from "react-router";

import type { Agent, Page, PageGet, PageVersion } from "../../api";
import { agentSeed } from "../../lib/agents";
import { plainIssue, plainWarning, whenWords } from "./lib";

/**
 * The story of a page in the owner's words: when, which agent, in which chat, what is live, and
 * anything wrong with the build. Older versions can be gone back to; every action asks first.
 */
export function Versions({
  page,
  versions,
  agents,
  primaryVersion,
  busyVersion,
  onPublish,
}: {
  page: Page;
  versions: PageVersion[];
  agents: Agent[];
  /** The version the page's main button already offers; no second button for it. */
  primaryVersion: number | null;
  busyVersion: number | null;
  onPublish: (version: number) => void;
}) {
  return (
    <RowGroup
      title="Versions"
      aside={versions.length}
      note="Every version stays here. Going back to one doesn't delete the newer ones."
    >
      {versions.map((v) => {
        const maker = agents.find((a) => a.id === v.madeBy?.agentId) ?? null;
        const goBack = page.liveVersion !== null && v.version < page.liveVersion;
        const action = v.live || v.version === primaryVersion ? null : goBack ? "back" : "publish";
        return (
          <div key={v.id} className="pg-version" data-testid="version-row" data-live={v.live}>
            <div className="pg-version__text">
              <div className="pg-version__head">
                <span>Version {v.version}</span>
                {v.live ? (
                  <Badge variant="success" dot>
                    Live
                  </Badge>
                ) : v.version === page.latestVersion ? (
                  <Badge dot>Newest</Badge>
                ) : null}
              </div>
              <div className="pg-version__meta">
                {maker ? <AgentAvatar seed={agentSeed(maker)} size="xs" /> : null}
                <span>{maker ? maker.name : "An agent"}</span>
                {v.madeBy?.threadId ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <Link className="pg-version__link polvo-link" to={`/chat/${v.madeBy.threadId}`}>
                      In {maker ? `${maker.name}'s` : "their"} chat
                    </Link>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <span>{whenWords(v.createdAt)}</span>
              </div>
              {v.warnings && v.warnings.length > 0 ? (
                <ul className="pg-version__notes" aria-label={`Notes on version ${v.version}`}>
                  {v.warnings.map((w) => (
                    <li key={w}>
                      <Icon icon={WarningIcon} size={16} />
                      <span>{plainWarning(w)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            {action ? (
              <div className="pg-version__action">
                <Button
                  size="sm"
                  loading={busyVersion === v.version}
                  aria-label={`${action === "back" ? "Go back to" : "Publish"} version ${v.version}`}
                  onClick={() => onPublish(v.version)}
                >
                  {action === "back" ? "Go back to this version" : "Publish this version"}
                </Button>
              </div>
            ) : null}
          </div>
        );
      })}
    </RowGroup>
  );
}

/** The last build the server turned away, in plain words, with the way to get it fixed. */
export function BuildProblems({
  rejected,
  makerName,
  onAsk,
}: {
  rejected: NonNullable<PageGet["rejected"]>;
  makerName: string | null;
  onAsk: (() => void) | null;
}) {
  return (
    <Banner
      tone="warning"
      title="The agent's last build had problems"
      action={
        onAsk ? (
          <Button size="sm" onClick={onAsk}>
            {makerName ? `Ask ${makerName} to fix it` : "Ask for a fix"}
          </Button>
        ) : undefined
      }
    >
      <span>
        {whenWords(rejected.at)}. Nothing from it was saved, so the page is exactly as it was.
      </span>
      <ul className="pg-problems">
        {rejected.issues.map((issue) => {
          const { text, where } = plainIssue(issue);
          return (
            <li key={`${issue.reason}:${issue.file ?? ""}:${issue.line ?? ""}`}>
              <span>{text}</span>
              {where ? <span className="pg-problems__where">{where}</span> : null}
            </li>
          );
        })}
      </ul>
    </Banner>
  );
}
