import { GithubLogoIcon } from "@phosphor-icons/react/dist/csr/GithubLogo";
import { Banner, Button, EmptyState, Icon, useToast } from "@polvo/ui";
import { useNavigate } from "react-router";

import { errorMessage, usePlugins } from "../../api";
import {
  canPretendGithubStates,
  useGithubOverview,
  useGithubRepos,
  usePauseGithub,
  usePretendGithubState,
} from "../../api/github";
import { Disclosure } from "../../components/Disclosure";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { GithubConnectionSection } from "./GithubConnection";
import { GithubRepos } from "./GithubRepos";
import { tokenWorks } from "./githubWords";
import "../settings/settings.css";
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

/**
 * Route `/github`, the GitHub place on the strip (#625) and the app's one GitHub entry: the bot
 * account's connection (a setup guide until there is a token), then the repositories it reaches.
 * Nothing about pull requests, issues, automations or runs: those live where they are worked on.
 */
export function GithubPage() {
  const plugins = usePlugins();
  const plugin = plugins.data?.find((p) => p.id === "github");
  const on = plugin?.state.enabled === true;
  const overview = useGithubOverview(on);
  const works = overview.data ? tokenWorks(overview.data.connection) : false;
  const repos = useGithubRepos(on && works);
  const navigate = useNavigate();

  return (
    <PageScaffold
      title="GitHub"
      description="The bot account polvo works as on GitHub, and the repositories it can reach."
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
              {works ? <GithubRepos query={repos} /> : null}
              {canPretendGithubStates() ? <DemoStates /> : null}
            </>
          )}
        </QueryView>
      )}
    </PageScaffold>
  );
}

/**
 * A pause set before this page lost its switch (#625) would hold everything with no way back:
 * while one is on, say so and offer Resume. Nothing here starts a pause.
 */
function PausedBanner() {
  const pause = usePauseGithub();
  const { toast } = useToast();
  return (
    <Banner
      tone="info"
      title="Everything on GitHub is paused."
      action={
        <Button
          size="sm"
          loading={pause.isPending}
          onClick={() =>
            pause.mutate(false, {
              onError: (err) =>
                toast({
                  title: errorMessage(err, "Couldn't change that. Try again."),
                  variant: "danger",
                }),
            })
          }
        >
          Resume
        </Button>
      }
    >
      Nothing runs on any repository, your own GitHub automations included.
    </Banner>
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
