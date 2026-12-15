import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { LockSimpleIcon } from "@phosphor-icons/react/dist/csr/LockSimple";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { Badge, Button, EmptyState, Icon, Input, RowGroup, useToast } from "@polvo/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";

import { errorMessage } from "../../api";
import { usePauseGithubRepo, type GithubRepo } from "../../api/github";
import { QueryView } from "../../components/QueryView";
import { safeHref } from "../../lib/links";
import { SEARCH_FROM, filterRepos, repoHref, repoLine } from "./githubWords";

export interface ReposProps {
  query: UseQueryResult<{ items: GithubRepo[]; truncated: boolean }>;
}

/**
 * The repositories the token reaches, one flat row each: the name (a link out to GitHub), whether
 * it is private, archived or paused, its default branch and whether the bot can push. Nothing
 * about pull requests, issues or automations (#625). A search box above 8 repos.
 */
export function GithubRepos({ query }: ReposProps) {
  const [search, setSearch] = useState("");
  return (
    <QueryView
      query={query}
      label="repositories"
      isEmpty={(d) => d.items.length === 0}
      empty={{
        title: "The bot can't see any repositories yet",
        description:
          "Add the bot account to a repository on GitHub (Settings, Collaborators), accept the invitation as the bot, then check again.",
      }}
    >
      {(data) => {
        const shown = filterRepos(data.items, search);
        return (
          <RowGroup
            title="Repositories"
            aside={`${data.items.length}`}
            note={
              data.truncated
                ? "The bot can see more than 500 repositories. Only the first 500 are listed."
                : undefined
            }
          >
            {data.items.length > SEARCH_FROM ? (
              <div className="set-pad gh-search">
                <Input
                  type="search"
                  aria-label="Find a repository"
                  placeholder="Find a repository"
                  leadingIcon={<Icon icon={MagnifyingGlassIcon} />}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            ) : null}
            {shown.length === 0 ? (
              <EmptyState
                title="No repository by that name"
                description="Check the spelling, or clear the search."
              />
            ) : (
              shown.map((r) => <RepoRow key={r.fullName} repo={r} />)
            )}
          </RowGroup>
        );
      }}
    </QueryView>
  );
}

function RepoRow({ repo }: { repo: GithubRepo }) {
  const href = safeHref(repoHref(repo.fullName));
  return (
    <div className="set-row gh-repo" role="group" aria-label={repo.fullName}>
      <div className="set-row__text">
        <span className="set-row__label">
          {href ? (
            <a className="polvo-link gh-repo__name" href={href} target="_blank" rel="noreferrer">
              {repo.fullName}
              <Icon icon={ArrowSquareOutIcon} size={14} label="(opens GitHub)" />
            </a>
          ) : (
            <span className="gh-repo__name">{repo.fullName}</span>
          )}
          {repo.private ? (
            <Badge>
              <Icon icon={LockSimpleIcon} size={12} />
              Private
            </Badge>
          ) : null}
          {repo.archived ? <Badge>Archived</Badge> : null}
          {repo.paused ? <Badge variant="warning">Paused</Badge> : null}
        </span>
        <span className="set-row__line">{repoLine(repo)}</span>
      </div>
      {repo.paused ? (
        <div className="set-row__end">
          <ResumeRepo fullName={repo.fullName} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * A repository paused before this page lost its Pause (#625) would stay paused with no way back:
 * Resume shows on it alone. Nothing here pauses one.
 */
function ResumeRepo({ fullName }: { fullName: string }) {
  const pause = usePauseGithubRepo();
  const { toast } = useToast();
  return (
    <Button
      size="sm"
      variant="secondary"
      leadingIcon={<Icon icon={PlayIcon} />}
      loading={pause.isPending}
      aria-label={`Resume ${fullName}`}
      onClick={() =>
        pause.mutate(
          { fullName, paused: false },
          {
            onError: (err) =>
              toast({
                title: errorMessage(err, "Couldn't change that. Try again."),
                variant: "danger",
              }),
          },
        )
      }
    >
      Resume
    </Button>
  );
}
