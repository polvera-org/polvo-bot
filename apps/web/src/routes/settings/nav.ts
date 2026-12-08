import { GithubLogoIcon } from "@phosphor-icons/react/dist/csr/GithubLogo";

import { ADVANCED_GROUP, type Destination } from "../../layout/destinations";
import { house } from "../../layout/glyph";

/**
 * What Settings home and the settings sidebar both list beyond `SETTINGS_GROUPS`.
 *
 * A plugin with a settings screen of its own gets a row while it is switched on, at the end of
 * Connections (`SETTINGS_GROUPS` stays the one list the jump sheet also reads).
 */
export const PLUGIN_SCREENS: Record<string, Destination> = {
  github: {
    to: "/settings/github",
    label: "GitHub",
    gloss: "Reviews and small fixes on your pull requests",
    icon: house(GithubLogoIcon),
    scope: "space",
  },
};

/** The group plugin screens join, after its fixed rows. */
export const PLUGIN_SCREENS_GROUP = "Connections";

const ADVANCED_TO = "/settings/advanced";

const clean = (pathname: string) => pathname.replace(/\/+$/, "") || "/";
const under = (path: string, to: string) => path === to || path.startsWith(`${to}/`);

/**
 * Which of the listed rows (`rows`, their `to`) the open page belongs to, for the sidebar to keep
 * it lit: the row of the page itself or of the page it sits under (`/agents/a1/edit` → Agents).
 * The pages behind Advanced light Advanced, unless one has a row of its own (Spaces, with more
 * than one space). Null on the overview, and on a page no row leads to.
 */
export function currentSetting(pathname: string, rows: readonly string[]): string | null {
  const path = clean(pathname);
  const own = rows.filter((to) => under(path, to)).sort((a, b) => b.length - a.length)[0];
  if (own !== undefined) return own;
  if (rows.includes(ADVANCED_TO) && ADVANCED_GROUP.items.some((d) => under(path, d.to)))
    return ADVANCED_TO;
  return null;
}
