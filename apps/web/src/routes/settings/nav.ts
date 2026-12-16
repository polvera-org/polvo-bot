import { ADVANCED_GROUP } from "../../layout/destinations";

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
