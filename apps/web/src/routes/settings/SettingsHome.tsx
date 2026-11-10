import { Avatar, RowGroup } from "@polvo/ui";

import { useAgents, useCredentials, useSkills, useWorkspaces } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { SETTINGS_GROUPS } from "../../layout/destinations";
import { initialsOf } from "../../layout/initials";
import { useActiveSpace } from "../../state/useActiveSpace";

/**
 * Route `/settings`: one calm list that leads to everything that is not a conversation. Each row
 * says what it is in plain words, so nobody has to open it to find out.
 */
export function SettingsHome() {
  const { space, spaces } = useActiveSpace();
  const counts: Record<string, number | undefined> = {
    "/agents": useAgents().data?.length,
    "/skills": useSkills().data?.length,
    "/settings/workspaces": useWorkspaces().data?.length,
    "/settings/credentials": useCredentials().data?.length,
  };

  return (
    <PageScaffold title="Settings">
      <RowGroup aria-label="Space">
        <LinkRow
          to="/settings/spaces"
          icon={<Avatar initials={initialsOf(space?.name ?? "")} size="sm" />}
          label={space?.name ?? "Space"}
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
