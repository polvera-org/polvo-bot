import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { CountBadge, Icon, Input } from "@polvo/ui";
import { useState, type ReactNode } from "react";
import { useLocation } from "react-router";

import { usePlugins } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { useProgramPlugins } from "../../components/programs/usePrograms";
import {
  ACCOUNT_DESTINATION,
  ADVANCED_GROUP,
  SETTINGS_GROUPS,
  type Destination,
  type DestinationGroup,
} from "../../layout/destinations";
import { matchesQuery } from "../../layout/JumpSheet";
import { useActiveSpace } from "../../state/useActiveSpace";
import { connectionValue } from "./AiSettings";
import { currentSetting, PLUGIN_SCREENS, PLUGIN_SCREENS_GROUP } from "./nav";

import "./settings-sidebar.css";

const SPACES = ADVANCED_GROUP.items.find((d) => d.to === "/settings/spaces");

const haystack = (d: Destination) => `${d.label} ${d.gloss} ${d.keywords ?? ""}`.toLowerCase();

/** The groups the sidebar lists: the same as Settings home, plus Advanced's pages while searching. */
function useGroups(searching: boolean): DestinationGroup[] {
  const { spaces } = useActiveSpace();
  const pluginScreens = (usePlugins().data ?? [])
    .filter((p) => p.state.enabled)
    .flatMap((p) => PLUGIN_SCREENS[p.id] ?? []);
  // With one space (most owners) the spaces page waits behind Advanced, as on the home.
  const you = [ACCOUNT_DESTINATION, ...(spaces.length > 1 && SPACES ? [SPACES] : [])];
  return [
    { title: "", items: you },
    ...SETTINGS_GROUPS.map((g) =>
      g.title === PLUGIN_SCREENS_GROUP ? { ...g, items: [...g.items, ...pluginScreens] } : g,
    ),
    // While searching, Advanced's pages too, less the ones already listed above (Spaces).
    ...(searching
      ? [{ ...ADVANCED_GROUP, items: ADVANCED_GROUP.items.filter((d) => !you.includes(d)) }]
      : []),
  ];
}

/**
 * The sidebar of Settings on tablet and desktop (`layout/sidebars.tsx`): every section by name,
 * in the groups and words of Settings home, with the open one lit, so moving between sections
 * takes one click and no back arrow. A field on top narrows the list by the same words the jump
 * sheet knows; while it has words, the pages behind Advanced are listed too. The one thing it
 * says beyond names: a lime dot on "AI connection" while no program is ready.
 */
export function SettingsSidebar() {
  const { pathname } = useLocation();
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const groups = useGroups(searching)
    .map((g) => ({ ...g, items: g.items.filter((d) => matchesQuery(haystack(d), query)) }))
    .filter((g) => g.items.length > 0);
  const current = currentSetting(
    pathname,
    groups.flatMap((g) => g.items.map((d) => d.to)),
  );
  const programs = useProgramPlugins();
  const notReady = !programs.isPending && !connectionValue(programs.programs).ready;
  const trailing: Record<string, ReactNode> = notReady
    ? {
        "/settings/ai": (
          <CountBadge dot tone="warning" label="Not connected" className="settings-side__needs" />
        ),
      }
    : {};

  return (
    <div className="settings-side">
      <div className="settings-side__search">
        <Input
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          leadingIcon={<Icon icon={MagnifyingGlassIcon} />}
          value={query}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <nav aria-label="Settings sections" className="settings-side__nav polvo-scroll">
        {groups.map((group) => (
          <section
            key={group.title || "you"}
            className="settings-side__group"
            aria-label={group.title || "You"}
          >
            {group.title ? <h3 className="settings-side__title polvo-label">{group.title}</h3> : null}
            {group.items.map(({ to, label, icon: Glyph }) => (
              <LinkRow
                key={to}
                to={to}
                className="settings-side__row"
                icon={<Glyph />}
                label={label}
                current={to === current}
                trailing={trailing[to]}
              />
            ))}
          </section>
        ))}
        {groups.length === 0 ? (
          <p className="settings-side__empty">Nothing called &quot;{query.trim()}&quot;</p>
        ) : null}
      </nav>
    </div>
  );
}
