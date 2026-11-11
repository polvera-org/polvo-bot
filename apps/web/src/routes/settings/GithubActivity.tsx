import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import {
  AgentAvatar,
  Banner,
  Button,
  EmptyState,
  Icon,
  RowGroup,
  SkeletonList,
  StatusPill,
} from "@polvo/ui";
import { Link } from "react-router";

import { useGithubRuns, type GithubRun } from "../../api/github";
import { safeHref } from "../../lib/links";
import { approvalHref, findingsText, runFace, runLabel, runTone, timeAgo } from "./githubWords";

/** A link out to GitHub. The address came from GitHub, so only web addresses become links. */
function Out({ href, children }: { href: string | null; children: string }) {
  const safe = safeHref(href);
  if (!safe) return null;
  return (
    <a className="polvo-link gh-out" href={safe} target="_blank" rel="noreferrer">
      {children}
      <Icon icon={ArrowSquareOutIcon} size={14} label="(opens GitHub)" />
    </a>
  );
}

/**
 * Recent reviews and fixes, newest first, a page at a time. The Reviewer's face says how each
 * went; the words always say it too. An escalated run says it waits for you and where to answer.
 */
export function GithubActivity({
  query,
  reviewerSeed,
}: {
  query: ReturnType<typeof useGithubRuns>;
  reviewerSeed: string;
}) {
  // The same three states as `QueryView`, for a list read a page at a time.
  if (query.isPending) return <SkeletonList label="Loading recent activity" />;
  if (query.isError)
    return (
      <Banner
        tone="danger"
        title="Couldn't load recent activity."
        action={
          <Button size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  const runs = query.data.pages.flatMap((p) => p.items);
  return (
    <RowGroup title="Recent activity">
      {runs.length === 0 ? (
        <EmptyState
          title="Nothing yet"
          description="Reviews show up here a few minutes after a pull request changes."
        />
      ) : (
        runs.map((r) => <RunRow key={r.id} run={r} reviewerSeed={reviewerSeed} />)
      )}
      {query.hasNextPage ? (
        <div className="set-pad">
          <Button
            size="sm"
            variant="secondary"
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            Show older
          </Button>
        </div>
      ) : null}
    </RowGroup>
  );
}

function RunRow({ run: r, reviewerSeed }: { run: GithubRun; reviewerSeed: string }) {
  const findings = findingsText(r.findings);
  const answer = approvalHref(r);
  const what = r.kind === "review" ? "Review" : "Fix";
  return (
    <div className="set-row gh-run" role="group" aria-label={`${what} of ${r.repo} #${r.prNumber}`}>
      <span className="set-row__lead">
        <AgentAvatar seed={reviewerSeed} size={32} state={runFace(r.state)} />
      </span>
      <div className="set-row__text">
        <span className="set-row__label">
          <span className="gh-run__what">
            {what} · {r.repo} #{r.prNumber}
          </span>
          <StatusPill tone={runTone(r.state)}>{runLabel(r)}</StatusPill>
        </span>
        <span className="set-row__line gh-run__title">{r.prTitle}</span>
        {findings || r.fromFork ? (
          <span className="set-row__line">
            {[findings, r.fromFork ? "From a fork: review only" : null].filter(Boolean).join(" · ")}
          </span>
        ) : null}
        {r.message ? <span className="set-row__line">{r.message}</span> : null}
        {r.state === "escalated" ? (
          <span className="set-row__line gh-run__yours">
            {answer ? (
              <>
                It waits for you.{" "}
                <Link className="polvo-link" to={answer}>
                  Answer it in the automation&apos;s run
                </Link>
              </>
            ) : r.reason === "needs_human" ? (
              "It waits for you: polvo asks for your OK in the automation's chat."
            ) : (
              "Nothing was pushed. Have a look at the pull request."
            )}
          </span>
        ) : null}
        <span className="gh-run__links">
          <Out href={r.prUrl}>Pull request</Out>
          <Out href={r.links.review}>Review</Out>
          <Out href={r.links.fixPr}>Fix PR</Out>
        </span>
      </div>
      <span className="gh-run__when">{timeAgo(r.finishedAt ?? r.startedAt ?? r.createdAt)}</span>
    </div>
  );
}
