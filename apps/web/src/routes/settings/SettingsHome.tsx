import { Avatar, RowGroup } from "@polvo/ui";

import {
  useAgents,
  useBudget,
  useCredentials,
  useMe,
  useSkills,
  useWorkspaces,
} from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { SETTINGS_GROUPS } from "../../layout/destinations";
import { initialsOf } from "../../layout/initials";
import { useActiveSpace } from "../../state/useActiveSpace";
import { money, monthName } from "./shared";

/**
 * Route `/settings`: one calm list that leads to everything that is not a conversation. It holds
 * no setting itself. The owner and the current space come first, like the top of a messenger's
 * settings; every row says in one line what it is for, so nobody opens it to find out.
 */
export function SettingsHome() {
  const { space, spaces } = useActiveSpace();
  const me = useMe().data;
  const budget = useBudget().data;
  const counts: Record<string, string | number | undefined> = {
    "/agents": useAgents().data?.length,
    "/skills": useSkills().data?.length,
    "/settings/workspaces": useWorkspaces().data?.length,
    "/settings/credentials": useCredentials().data?.length,
    "/settings/budgets": budget ? `${money(budget.spentThisMonthUsd)} in ${monthName()}` : undefined,
  };

  return (
    <PageScaffold title="Settings">
      <RowGroup aria-label="You and your space">
        <LinkRow
          to="/settings/about"
          icon={<Avatar name={me?.name ?? "Owner"} size="md" />}
          label={me?.name ?? "You"}
          description={me?.email ?? "Signed in as the owner"}
        />
        <LinkRow
          to="/settings/spaces"
          icon={<Avatar initials={initialsOf(space?.name ?? "")} size="md" />}
          label={space?.name ?? "Your space"}
          description={
            spaces.length > 1
              ? `One of your ${spaces.length} spaces. Switch, rename or add one.`
              : "Your space. Rename it, or add another for a separate team."
          }
        />
      </RowGroup>
      {SETTINGS_GROUPS.map((group) => (
        <RowGroup key={group.title} title={group.title}>
          {group.items.map(({ to, label, gloss, icon: Icon }) => (
            <LinkRow
              key={to}
              to={to}
              icon={<Icon />}
              label={label}
              description={gloss}
              value={counts[to]}
            />
          ))}
        </RowGroup>
      ))}
    </PageScaffold>
  );
}
