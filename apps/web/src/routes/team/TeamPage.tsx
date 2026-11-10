import {
  AgentAvatar,
  Banner,
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Menu,
  MenuItem,
  NavRow,
  RowGroup,
  SegmentedControl,
  SkeletonList,
} from "@polvo/ui";
import {
  Ellipsis,
  Eraser,
  LayoutList,
  MessagesSquare,
  Network,
  ShieldCheck,
  Sparkles,
  Users,
  Waypoints,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";

import {
  canPretendTeamStates,
  useAgents,
  useEdges,
  useInvalidateSpace,
  useMe,
  useTeamSuggestion,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { useIsPhone } from "../../lib/viewport";
import { DemoStates } from "./DemoStates";
import { buildTeam, type Team } from "./model";
import { missingLines, SuggestedSheet } from "./SuggestedSheet";
import { TeamList, TeamSentences } from "./TeamList";
import { TeamPicture } from "./TeamPicture";
import { TeamSheet, type SheetView } from "./TeamSheet";
import { useTeamEdit } from "./useTeamEdit";

import "./team.css";

type Look = "picture" | "list";
const LOOK_KEY = "polvo.team.look";

function readLook(): Look {
  try {
    return localStorage.getItem(LOOK_KEY) === "list" ? "list" : "picture";
  } catch {
    return "picture";
  }
}

/**
 * Route `/team`: who can ask whom. A picture of the team (the owner on top, each agent below the
 * ones who can ask it), and one gesture to change it: tap an agent, add or remove a helper.
 * `?agent=<id>` opens that agent straight away (from its profile or editor).
 */
export function TeamPage() {
  const agents = useAgents();
  const edges = useEdges();
  const suggestion = useTeamSuggestion();
  const me = useMe().data;
  const phone = useIsPhone();
  const navigate = useNavigate();
  const invalidate = useInvalidateSpace();
  const [params, setParams] = useSearchParams();

  const [look, setLook] = useState<Look>(readLook);
  const [sheet, setSheet] = useState<SheetView | null>(() => {
    const id = params.get("agent");
    return id ? { kind: "agent", id } : null;
  });
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);

  const team = useMemo(
    () => (agents.data && edges.data ? buildTeam(agents.data, edges.data) : null),
    [agents.data, edges.data],
  );
  const edit = useTeamEdit(team);
  const missing = team ? missingLines(team, suggestion.data) : [];
  const anyBusy = team?.lines.some((l) => l.inUse) ?? false;

  // A helper at work finishes by itself: look again now and then while one is busy.
  useEffect(() => {
    if (!anyBusy) return;
    const t = setInterval(() => void invalidate("team", "edges"), 4000);
    return () => clearInterval(t);
  }, [anyBusy, invalidate]);

  // New agents (from the marketplace, say) may bring a suggestion with them.
  useEffect(() => {
    void invalidate("team", "suggested");
  }, [agents.data?.length, invalidate]);

  function chooseLook(v: string) {
    const next: Look = v === "list" ? "list" : "picture";
    setLook(next);
    try {
      localStorage.setItem(LOOK_KEY, next);
    } catch {
      /* per-viewer convenience only */
    }
  }

  function closeSheet() {
    setSheet(null);
    if (params.has("agent")) {
      const next = new URLSearchParams(params);
      next.delete("agent");
      setParams(next, { replace: true });
    }
  }

  const several = (team?.members.length ?? 0) > 1;
  const showList = phone || look === "list";

  return (
    <PageScaffold
      title="Who can ask whom"
      back="/settings"
      width="wide"
      description="An agent can hand part of its work to another agent and get a report back, but only if you let it here."
      primaryAction={
        several ? { label: "Add a helper", onClick: () => setSheet({ kind: "choose" }) } : undefined
      }
      actions={
        team && (missing.length > 0 || team.lines.length > 0) ? (
          <Menu
            aria-label="More for the team"
            trigger={(p) => (
              <IconButton {...p} icon={<Ellipsis />} aria-label="More for the team" />
            )}
          >
            {missing.length > 0 ? (
              <MenuItem icon={<Sparkles />} onSelect={() => setSuggestOpen(true)}>
                Use the suggested team…
              </MenuItem>
            ) : null}
            {team.lines.length > 0 ? (
              <MenuItem icon={<Eraser />} danger onSelect={() => setClearOpen(true)}>
                Clear all…
              </MenuItem>
            ) : null}
          </Menu>
        ) : null
      }
    >
      <div className="team-page">
        <QueryView
          query={agents}
          label="your team"
          empty={{
            icon: <Users />,
            title: "No agents yet",
            description:
              "This is where agents get permission to hand work to each other. Add your first agent to start.",
            action: (
              <Button variant="primary" onClick={() => void navigate("/agents/new")}>
                New agent
              </Button>
            ),
          }}
        >
          {() =>
            edges.isError ? (
              <Banner
                tone="danger"
                title="Couldn't load who can ask whom."
                action={
                  <Button size="sm" onClick={() => void edges.refetch()}>
                    Try again
                  </Button>
                }
              />
            ) : !team ? (
              <SkeletonList label="Loading who can ask whom" />
            ) : (
              <>
                {several ? (
                  <Hints
                    team={team}
                    suggested={missing.length > 0}
                    onSuggested={() => setSuggestOpen(true)}
                    onAdd={() => setSheet({ kind: "choose" })}
                  />
                ) : null}

                {several && !phone ? (
                  <div className="team-page__bar">
                    <SegmentedControl
                      aria-label="Show the team as"
                      size="sm"
                      value={look}
                      onValueChange={chooseLook}
                      options={[
                        { value: "picture", label: "Picture", icon: <Network /> },
                        { value: "list", label: "List", icon: <LayoutList /> },
                      ]}
                    />
                    {look === "picture" ? (
                      <span className="team-page__tip">
                        Tap an agent to change who it can ask. Or drag from one agent onto another.
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {!several ? null : showList ? (
                  <TeamList team={team} onOpen={(id) => setSheet({ kind: "agent", id })} />
                ) : (
                  <section aria-label="Team picture" className="team-page__picture">
                    <TeamPicture
                      team={team}
                      ownerName={me?.name ?? "You"}
                      focusId={sheet && sheet.kind !== "choose" ? sheet.id : null}
                      joined={edit.joined}
                      onOpen={(id) => setSheet({ kind: "agent", id })}
                      onConnect={(from, to) => void edit.add(from, to)}
                    />
                    <TeamSentences team={team} />
                  </section>
                )}

                {several ? (
                  <HowItWorks team={team} />
                ) : (
                  <OnItsOwn team={team} onNew={() => void navigate("/agents/new")} />
                )}

                {canPretendTeamStates() ? <DemoStates team={team} /> : null}

                <TeamSheet
                  team={team}
                  edit={edit}
                  view={sheet}
                  onView={setSheet}
                  onClose={closeSheet}
                />
                <SuggestedSheet
                  team={team}
                  suggestion={suggestion.data}
                  open={suggestOpen}
                  onClose={() => setSuggestOpen(false)}
                  onApply={() => {
                    edit.addMany(missing, "Your team now works the suggested way.");
                    setSuggestOpen(false);
                  }}
                />
                <ConfirmDialog
                  open={clearOpen}
                  onClose={() => setClearOpen(false)}
                  onConfirm={() => {
                    edit.clear();
                    setClearOpen(false);
                  }}
                  title="Clear who can ask whom?"
                  description="No agent will be able to hand work to another until you allow it again. Your agents and their chats stay. You can undo right after."
                  confirmLabel="Clear all"
                />
              </>
            )
          }
        </QueryView>
      </div>
    </PageScaffold>
  );
}

/** A line under the description that teaches, only when there is something to learn. */
function Hints({
  team,
  suggested,
  onSuggested,
  onAdd,
}: {
  team: Team;
  suggested: boolean;
  onSuggested: () => void;
  onAdd: () => void;
}) {
  if (suggested)
    return (
      <Banner
        tone="info"
        icon={<Sparkles />}
        title="Your ready-made agents come with a suggested team"
        action={
          <Button size="sm" onClick={onSuggested}>
            See it
          </Button>
        }
      >
        See who would ask whom before anything changes.
      </Banner>
    );
  if (team.lines.length === 0)
    return (
      <Banner
        tone="info"
        icon={<Waypoints />}
        title="Nobody hands work to anyone yet"
        action={
          <Button size="sm" onClick={onAdd}>
            Add a helper
          </Button>
        }
      >
        Tap an agent to choose who it can ask for help.
      </Banner>
    );
  return null;
}

/** What handing work over means, in this team's own names. */
function HowItWorks({ team }: { team: Team }) {
  const first = team.lines[0];
  const a = first ? team.byId.get(first.fromAgentId)! : team.members[0]!;
  const b = first ? team.byId.get(first.toAgentId)! : team.members[1]!;
  const example = first
    ? `${a.name} can ask ${b.name} to take on a task. ${b.name} reports back, and you see it in ${a.name}'s chat.`
    : `If ${a.name} could ask ${b.name}, it would hand over a task and get a report back. You'd see it in ${a.name}'s chat.`;
  return (
    <RowGroup title="How handing work over works" className="team-how">
      <NavRow icon={<MessagesSquare />} label="You see every hand-off" description={example} />
      <NavRow
        icon={<ShieldCheck />}
        label="A helper never gets more access than the agent that asked"
        description="It can only use the tools and keys both of them have."
      />
      <NavRow
        icon={<Waypoints />}
        label="One helper at a time, and no circles"
        description="Work can be handed on at most three times in a row, and never back to someone already on it."
      />
    </RowGroup>
  );
}

/** One agent: nothing to connect yet. Said warmly, with the way forward. */
function OnItsOwn({ team, onNew }: { team: Team; onNew: () => void }) {
  const m = team.members[0]!;
  return (
    <EmptyState
      icon={<AgentAvatar seed={m.seed} size="lg" mood="calm" />}
      title={`${m.name} is on its own for now`}
      description={`Add another agent and ${m.name} can hand it work: look something up, write a draft, check a change.`}
      action={
        <Button variant="primary" onClick={onNew}>
          New agent
        </Button>
      }
    />
  );
}
