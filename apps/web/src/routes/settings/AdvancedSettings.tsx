import { ORCHESTRATION_DEFAULTS, type SpaceSettingsDto } from "@polvo/shared";
import { RowGroup } from "@polvo/ui";

import { useSpaceSettings } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { ADVANCED_GROUP } from "../../layout/destinations";
import { useActiveSpace } from "../../state/useActiveSpace";
import { DeleteRow } from "./DangerZone";
import "./settings.css";

type Orchestration = keyof typeof ORCHESTRATION_DEFAULTS;

/** How many of the helper and merge limits differ from a new space's. A missing one is the default. */
export function helpersChanged(s: Partial<Pick<SpaceSettingsDto, Orchestration>>): number {
  return (Object.keys(ORCHESTRATION_DEFAULTS) as Orchestration[]).filter(
    (k) => s[k] !== undefined && s[k] !== ORCHESTRATION_DEFAULTS[k],
  ).length;
}

/**
 * Route `/settings/advanced`: a menu, like the home, of what most people never change. The pages
 * keep their addresses and are still found by name in the jump sheet. "Delete this space" is the
 * last row of the last group, in flame.
 */
export function AdvancedSettings() {
  const { spaces } = useActiveSpace();
  const settings = useSpaceSettings().data;
  const helpers = settings ? helpersChanged(settings) : 0;
  const values: Record<string, string | number | undefined> = {
    "/settings/leads": helpers > 0 ? `${helpers} changed` : undefined,
    "/settings/spaces": spaces.length > 0 ? spaces.length : undefined,
  };
  return (
    <PageScaffold
      title="Advanced"
      back="/settings"
      description="You can leave all of this alone. The defaults are safe."
    >
      <RowGroup aria-label="Advanced settings">
        {ADVANCED_GROUP.items.map(({ to, label, gloss, icon: Glyph }) => (
          <LinkRow
            key={to}
            to={to}
            icon={<Glyph />}
            label={label}
            description={gloss}
            value={values[to]}
          />
        ))}
      </RowGroup>
      <DeleteRow kind="space" />
    </PageScaffold>
  );
}
