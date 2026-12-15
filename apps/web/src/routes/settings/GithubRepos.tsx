import { LockSimpleIcon } from "@phosphor-icons/react/dist/csr/LockSimple";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PauseIcon } from "@phosphor-icons/react/dist/csr/Pause";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import type { GithubLimitsDto } from "@polvo/shared";
import {
  AgentAvatar,
  Badge,
  Button,
  EmptyState,
  Icon,
  Input,
  RowGroup,
  useToast,
  type AgentAvatarState,
} from "@polvo/ui";
import { useState } from "react";
import { Link } from "react-router";

import { errorMessage } from "../../api";
import { usePauseGithubRepo, type GithubRepo, type GithubRun } from "../../api/github";
import { QueryView } from "../../components/QueryView";
import {
  SEARCH_FROM,
  filterRepos,
  lastActivity,
  repoLine,
  runFace,
  usageText,
} from "./githubWords";
import type { UseQueryResult } from "@tanstack/react-query";

export interface ReposProps {
  query: UseQueryResult<{ items: GithubRepo[]; truncated: boolean }>;
  limits: GithubLimitsDto | undefined;
  runs: GithubRun[];
  reviewerSeed: string;
  allPaused: boolean;
}

/**
 * Route `/settings/github`, the repositories: one row per repo the token can see, with the owner's
 * own automations that watch it. Nothing here switches an automation on: connecting GitHub
 * installs none (#622). Automations are made and changed in Automations.
 */
export function GithubRepos({ query, ...rest }: ReposProps) {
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
              shown.map((r) => <RepoRow key={r.fullName} repo={r} {...rest} />)
            )}
          </RowGroup>
        );
      }}
    </QueryView>
  );
}

function RepoRow({
  repo,
  limits,
  runs,
  reviewerSeed,
  allPaused,
}: Omit<ReposProps, "query"> & { repo: GithubRepo }) {
  const pause = usePauseGithubRepo();
  const { toast } = useToast();
  const latest = runs.find((x) => x.repo === repo.fullName);
  const usage = usageText(limits?.repos.find((u) => u.repo === repo.fullName));
  const watched = repo.automations.length > 0;
  const face: AgentAvatarState =
    repo.paused || allPaused ? "sleeping" : latest && watched ? runFace(latest.state) : "idle";

  return (
    <div className="gh-repo" role="group" aria-label={repo.fullName}>
      <div className="set-row gh-repo__head">
        <span className="set-row__lead">
          <AgentAvatar seed={reviewerSeed} size={32} state={face} />
        </span>
        <div className="set-row__text">
          <span className="set-row__label">
            <span className="gh-repo__name">{repo.fullName}</span>
            {repo.private ? (
              <Icon icon={LockSimpleIcon} size={14} label="Private" className="gh-muted" />
            ) : null}
            {repo.archived ? <Badge>Archived</Badge> : null}
          </span>
          <span className="set-row__line">{repoLine(repo) ?? lastActivity(latest)}</span>
          {usage && watched ? (
            <span className={`set-row__line ${usage.full ? "set-row__line--warn" : ""}`}>
              {usage.text}
            </span>
          ) : null}
          {watched ? (
            <span className="set-row__line gh-repo__others">
              Watched by{" "}
              {repo.automations.map((a, i) => (
                <span key={a.automationId}>
                  {i > 0 ? ", " : null}
                  <Link className="polvo-link" to={a.href}>
                    {a.name}
                  </Link>
                </span>
              ))}
            </span>
          ) : null}
        </div>
        {watched || repo.paused ? (
          <div className="set-row__end">
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Icon icon={repo.paused ? PlayIcon : PauseIcon} />}
              loading={pause.isPending}
              aria-label={`${repo.paused ? "Resume" : "Pause"} ${repo.fullName}`}
              onClick={() =>
                pause.mutate(
                  { fullName: repo.fullName, paused: !repo.paused },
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
              {repo.paused ? "Resume" : "Pause"}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
