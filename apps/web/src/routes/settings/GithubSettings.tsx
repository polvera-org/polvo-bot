import { GithubLogoIcon } from "@phosphor-icons/react/dist/csr/GithubLogo";
import { Banner, Button, EmptyState, Icon, RowGroup, Switch, useToast } from "@polvo/ui";
import { useNavigate } from "react-router";

import { errorMessage, useAgents, usePlugins } from "../../api";
import {
  canPretendGithubStates,
  useGithubOverview,
  useGithubRepos,
  useGithubRuns,
  usePauseGithub,
  usePretendGithubState,
} from "../../api/github";
import { Disclosure } from "../../components/Disclosure";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { GithubActivity } from "./GithubActivity";
import { GithubConnectionSection } from "./GithubConnection";
import { GithubRepos } from "./GithubRepos";
import { tokenWorks } from "./githubWords";
import "./github.css";

/** The demo states the mock offers (contract §9). Words match the mock's. */
export const GITHUB_DEMO_STATES = [
  { id: "no_token", label: "Not connected" },
  { id: "ok", label: "Connected, 3 repos" },
  { id: "escalated", label: "A run needs you" },
  { id: "expiring", label: "Token expires soon" },
  { id: "scopes_missing", label: "Token misses a permission" },
  { id: "actions_missing", label: "Review loop waits for Actions: Read" },
  { id: "expired", label: "Token expired" },
  { id: "invalid", label: "Token not accepted" },
  { id: "daily_limit", label: "Daily limit reached" },
  { id: "many_repos", label: "Connected, 14 repos" },
] as const;

/** The face the Reviewer has on this screen: the space's Reviewer agent, if it has one. */
function useReviewerSeed(): string {
  const reviewer = useAgents().data?.find((a) => a.name === "Reviewer");
  return reviewer ? agentSeed(reviewer) : "reviewer";
}

/**
 * Route `/settings/github`: the GitHub plugin's settings, for someone who is not an engineer.
 * Connecting GitHub is a token and a repo list, nothing more (#622): the connection first (a setup
 * guide until there is a token), then one row per repository with the owner's own automations
 * that watch it, then what happened lately, then the one switch that pauses everything. Nothing
 * here installs an automation.
 */
export function GithubSettings() {
  const plugins = usePlugins();
  const plugin = plugins.data?.find((p) => p.id === "github");
  const on = plugin?.state.enabled === true;
  const overview = useGithubOverview(on);
  const works = overview.data ? tokenWorks(overview.data.connection) : false;
  const repos = useGithubRepos(on && works);
  const runs = useGithubRuns(on && overview.data !== undefined);
  const seed = useReviewerSeed();
  const navigate = useNavigate();

  return (
    <PageScaffold
      title="GitHub"
      back="/settings"
      description="Connect a bot account with its token, and see the repositories it can reach. Nothing is set up for you: your automations with a GitHub trigger act on these repositories."
    >
      {plugins.isSuccess && !on ? (
        <EmptyState
          icon={<Icon icon={GithubLogoIcon} />}
          title="The GitHub plugin is switched off"
          description="Switch it on for this space first. Then come back here to connect a bot account."
          action={
            <Button onClick={() => void navigate("/plugins/github")}>Open the GitHub plugin</Button>
          }
        />
      ) : (
        <QueryView query={overview} label="GitHub" isEmpty={() => false} empty={{ title: "" }}>
          {(o) => (
            <>
              {o.paused ? <PausedBanner /> : null}
              <GithubConnectionSection connection={o.connection} />
              {works ? (
                <GithubRepos
                  query={repos}
                  limits={o.limits}
                  runs={runs.data?.pages.flatMap((p) => p.items) ?? []}
                  reviewerSeed={seed}
                  allPaused={o.paused}
                />
              ) : null}
              {o.connection.status !== "missing" || (runs.data?.pages[0]?.items.length ?? 0) > 0 ? (
                <GithubActivity query={runs} reviewerSeed={seed} />
              ) : null}
              {works ? <PauseAll paused={o.paused} /> : null}
              {canPretendGithubStates() ? <DemoStates /> : null}
            </>
          )}
        </QueryView>
      )}
    </PageScaffold>
  );
}

function PausedBanner() {
  const pause = usePauseGithub();
  return (
    <Banner
      tone="info"
      title="Everything on GitHub is paused."
      action={
        <Button size="sm" loading={pause.isPending} onClick={() => pause.mutate(false)}>
          Resume
        </Button>
      }
    >
      No reviews or fixes run, your own GitHub automations included.
    </Banner>
  );
}

function PauseAll({ paused }: { paused: boolean }) {
  const pause = usePauseGithub();
  const { toast } = useToast();
  return (
    <RowGroup title="Everything">
      <div className="set-pad">
        <Switch
          label="Pause everything"
          description="Stops every GitHub automation on every repository, your own included, until you switch it back. Nothing is switched off or lost."
          checked={paused}
          disabled={pause.isPending}
          onCheckedChange={(v) =>
            pause.mutate(v, {
              onError: (err) =>
                toast({
                  title: errorMessage(err, "Couldn't change that. Try again."),
                  variant: "danger",
                }),
            })
          }
        />
      </div>
    </RowGroup>
  );
}

/** Only while the demo data is on: put the screen in each state it can show. Gone with the mock. */
function DemoStates() {
  const pretend = usePretendGithubState();
  return (
    <Disclosure summary="Demo states">
      <div className="gh-demo">
        <p className="set-lede">Demo data only. Pretend GitHub is in another state.</p>
        <div className="set-actions">
          {GITHUB_DEMO_STATES.map((s) => (
            <Button
              key={s.id}
              size="sm"
              loading={pretend.isPending && pretend.variables === s.id}
              onClick={() => pretend.mutate(s.id)}
            >
              {s.label}
            </Button>
          ))}
        </div>
      </div>
    </Disclosure>
  );
}
