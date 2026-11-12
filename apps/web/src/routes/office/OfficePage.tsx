import { UsersIcon } from "@phosphor-icons/react/dist/csr/Users";
import { Icon, SkeletonList } from "@polvo/ui";
import { useMemo } from "react";
import { useNavigate } from "react-router";

import { useAgents, useEdges, useOffice, type CapacityDto } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { slotWords } from "../../layout/SlotMeter";
import { buildTeam } from "../team/model";
import { TeamSentences } from "../team/TeamList";
import { TeamPicture } from "../team/TeamPicture";
import { useLiveOf, useMainChatOf } from "../team/useLive";

import "../team/team.css";
import "./office.css";

/** "5 of 6 running · 2 waiting", or nothing until the numbers are in. */
export const officeLine = (c: CapacityDto | undefined): string | null => (c ? slotWords(c) : null);

/**
 * Route `/office`: the team live. The same picture as `/team`, read-only: who is running now, how
 * many runs of each at once ("×3"), who each works for, and the lines in use glowing. A tap opens
 * that agent's main chat. Polled every 2 s while the tab is visible (`useOffice`).
 */
export function OfficePage() {
  const agents = useAgents();
  const edges = useEdges();
  const office = useOffice();
  const liveOf = useLiveOf();
  const chatOf = useMainChatOf();
  const navigate = useNavigate();

  const team = useMemo(
    () => (agents.data && edges.data ? buildTeam(agents.data, edges.data, office.data) : null),
    [agents.data, edges.data, office.data],
  );
  const line = officeLine(office.data?.capacity);

  return (
    <PageScaffold
      title="Office"
      back="/"
      width="wide"
      description={
        <span className="office-page__line" role="status" data-testid="office-line">
          {line ?? " "}
        </span>
      }
    >
      <div className="office-page">
        <QueryView
          query={agents}
          label="your team"
          empty={{
            icon: <Icon icon={UsersIcon} />,
            title: "No agents yet",
            description: "When your agents work, you see them here.",
          }}
        >
          {() =>
            !team ? (
              <SkeletonList label="Loading the office" />
            ) : (
              <section aria-label="Who is working now" className="office-page__picture">
                <TeamPicture
                  team={team}
                  liveOf={liveOf}
                  readOnly
                  onOpen={(id) => void navigate(chatOf(id))}
                />
                <TeamSentences team={team} liveOf={liveOf} />
              </section>
            )
          }
        </QueryView>
      </div>
    </PageScaffold>
  );
}
