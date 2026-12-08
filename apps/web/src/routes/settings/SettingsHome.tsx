import { Avatar, RowGroup, StatusPill } from "@polvo/ui";
import type { ReactNode } from "react";

import {
  useAgents,
  useBudget,
  useCredentials,
  useMe,
  usePlugins,
  useSkills,
  useWorkspaces,
} from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { useProgramPlugins } from "../../components/programs/usePrograms";
import { ACCOUNT_DESTINATION, SETTINGS_GROUPS } from "../../layout/destinations";
import { initialsOf } from "../../layout/initials";
import { useActiveSpace } from "../../state/useActiveSpace";
import { connectionValue } from "./AiSettings";
import { PLUGIN_SCREENS, PLUGIN_SCREENS_GROUP } from "./nav";
import { money, monthName } from "./shared";

/**
 * Route `/settings`: one calm list that leads to everything that is not a conversation. It holds
 * no setting itself. The owner comes first, like the top of a messenger's settings; then the four
 * things everyone sets, the team, what Polvo is connected to, and the rest. Every row says in one
 * line what it is for, so nobody opens it to find out. The one place it says something is wrong:
 * "AI connection", while no program is ready. On tablet and desktop the same rows are also in the
 * settings sidebar beside every section (`SettingsSidebar`); this page stays the overview with
 * their values.
 */
export function SettingsHome() {
  const { space, spaces } = useActiveSpace();
  const me = useMe().data;
  const budget = useBudget().data;
  const programs = useProgramPlugins();
  const connection = connectionValue(programs.programs);
  const values: Record<string, ReactNode> = {
    "/settings/ai": programs.isPending ? undefined : connection.ready ? (
      connection.words
    ) : (
      <StatusPill tone="needs" size="xs">
        {connection.words}
      </StatusPill>
    ),
    "/agents": useAgents().data?.length,
    "/skills": useSkills().data?.length,
    "/settings/workspaces": useWorkspaces().data?.length,
    "/settings/credentials": useCredentials().data?.length,
    "/settings/budgets": budget ? `${money(budget.spentThisMonthUsd)} in ${monthName()}` : undefined,
  };
  const pluginScreens = (usePlugins().data ?? [])
    .filter((p) => p.state.enabled)
    .flatMap((p) => PLUGIN_SCREENS[p.id] ?? []);

  return (
    <PageScaffold title="Settings">
      <RowGroup aria-label="You">
        <LinkRow
          to={ACCOUNT_DESTINATION.to}
          icon={<Avatar name={me?.name ?? "Owner"} size="md" />}
          label={me?.name ?? "You"}
          description={ACCOUNT_DESTINATION.gloss}
        />
        {spaces.length > 1 ? (
          // With one space (most owners) the spaces page waits behind Advanced; renaming is in General.
          <LinkRow
            to="/settings/spaces"
            icon={<Avatar initials={initialsOf(space?.name ?? "")} size="md" />}
            label={space?.name ?? "Your space"}
            description={`One of your ${spaces.length} spaces. Switch, rename or add one.`}
          />
        ) : null}
      </RowGroup>
      {SETTINGS_GROUPS.map((group) => (
        <RowGroup key={group.title} title={group.title}>
          {[...group.items, ...(group.title === PLUGIN_SCREENS_GROUP ? pluginScreens : [])].map(
            ({ to, label, gloss, icon: Glyph }) => (
              <LinkRow
                key={to}
                to={to}
                icon={<Glyph />}
                label={label}
                description={gloss}
                value={values[to]}
              />
            ),
          )}
        </RowGroup>
      ))}
    </PageScaffold>
  );
}
