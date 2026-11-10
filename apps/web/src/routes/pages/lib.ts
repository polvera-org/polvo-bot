import type { DeployIssueDto } from "@polvo/shared";

import type { Agent, Page, PublishRequest, Skill } from "../../api";
import { formatDate, relativeDay } from "../../lib/dates";

/**
 * What a page is, in the one question the owner asks: is it live, and where?
 * - `live`: people can open it, and it is the newest version.
 * - `live-newer`: live, and a newer version is waiting to be published.
 * - `never`: built, never published. Only the owner can see it.
 * - `offline`: was live, taken down. The versions are all still here.
 */
export type PageState = "live" | "live-newer" | "never" | "offline";

export function stateOf(page: Page): PageState {
  if (page.status === "live") {
    return page.latestVersion !== null &&
      page.liveVersion !== null &&
      page.latestVersion > page.liveVersion
      ? "live-newer"
      : "live";
  }
  return page.status === "unpublished" ? "offline" : "never";
}

export const isLive = (page: Page) => page.status === "live";

/** The newest version that is not the live one and is not older than it: what Publish offers. */
export function nextVersion(page: Page): number | null {
  if (page.latestVersion === null) return null;
  return page.liveVersion === page.latestVersion ? null : page.latestVersion;
}

/**
 * Who can open a live page today: it is served from this machine, behind the owner's sign-in.
 * One sentence, so the chat's page card and the Pages screen never disagree.
 */
export const WHO_CAN_OPEN = "People on your network who are signed in to polvo";

/** "127.0.0.1:4430/polvera/zine-001" from "http://127.0.0.1:4430/polvera/zine-001/". */
export function shortAddress(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

/** "Today, 14:05", "Yesterday, 09:30", "Tuesday, 16:10", "Oct 25, 08:00". */
export function whenWords(iso: string, now: Date = new Date()): string {
  return `${relativeDay(iso, now)}, ${formatDate(iso, { hour: "2-digit", minute: "2-digit" })}`;
}

/** The open question about a page, if the owner has one: newest first, not stale, not moot. */
export function openRequest(
  requests: PublishRequest[],
  page: Page,
  now: string = new Date().toISOString(),
): PublishRequest | null {
  return (
    requests
      .filter(
        (r) =>
          r.pageName === page.name &&
          r.approval.expiresAt > now &&
          r.version !== null &&
          r.version !== page.liveVersion,
      )
      .sort((a, b) => b.approval.requestedAt.localeCompare(a.approval.requestedAt))[0] ?? null
  );
}

/** A "no" from the owner that still matters: recent, and the version is still not live. */
export function recentDecline(
  requests: PublishRequest[],
  page: Page,
  now: Date = new Date(),
): PublishRequest | null {
  const since = new Date(now.getTime() - 3 * 24 * 3_600_000).toISOString();
  return (
    requests
      .filter(
        (r) =>
          r.pageName === page.name &&
          r.version !== page.liveVersion &&
          (r.approval.decidedAt ?? r.approval.requestedAt) > since,
      )
      .sort((a, b) => (b.approval.decidedAt ?? "").localeCompare(a.approval.decidedAt ?? ""))[0] ??
    null
  );
}

/**
 * The server's accessibility notes are written for a developer ("index.html: 2 image(s) without
 * alt text (first on line 41)."). The owner gets the same fact in plain words, and never a file
 * name, a line or a rule.
 */
export function plainWarning(message: string): string {
  const images = /(\d+) image\(s\) without alt text/.exec(message);
  if (images) {
    const n = Number(images[1]);
    return n === 1
      ? "One picture has no description, so people who can't see it won't know what it shows."
      : `${n} pictures have no description, so people who can't see them won't know what they show.`;
  }
  if (/no lang attribute/.test(message))
    return "The page doesn't say which language it is in, so a screen reader may read it wrongly.";
  if (/no <title>/.test(message)) return "The page has no title, so its browser tab will be blank.";
  if (/no <meta name="viewport">/.test(message))
    return "The page isn't set up for phones, so a phone may show it zoomed out.";
  return "The agent left a note about this version that it could not describe.";
}

const ISSUE_WORDS: Record<string, string> = {
  index_missing: "There is no front page, so there would be nothing to show.",
  secret: "Something that looks like a password or a key is in a file. It was kept off the web.",
  password_input: "The page asks for a password. Pages can't collect passwords.",
  card_autocomplete: "The page asks for card details. Pages can't take payments.",
  embedded_frame: "The page tries to show another site inside itself, which isn't allowed.",
  event_handler: "A button or link runs a script written straight onto it, which isn't allowed.",
  script_url: "A link runs a script instead of going to a page, which isn't allowed.",
  meta_refresh: "The page sends people on to another site by itself, which isn't allowed.",
  base_element: "The page changes where all its other links point, which isn't allowed.",
  svg_script: "A drawing in the page contains a script, which isn't allowed.",
  svg_foreign_object: "A drawing in the page hides a web page inside it, which isn't allowed.",
  file_too_large: "A file is too big for a page.",
  deploy_too_large: "The whole page is too big.",
  too_many_files: "The page has too many files.",
  file_type: "A file is of a kind pages can't hold.",
  executable: "A file is a program, not part of a page.",
  not_utf8: "A text file isn't written in a way browsers can read.",
};

/** One refused-build problem in plain words, with where it was found when that helps. */
export function plainIssue(issue: DeployIssueDto): { text: string; where: string | null } {
  const text = ISSUE_WORDS[issue.reason] ?? issue.message;
  const where = issue.file ? (issue.line ? `${issue.file}, line ${issue.line}` : issue.file) : null;
  return { text, where };
}

/** A starter for asking the agent that made the page for changes. The owner finishes the sentence. */
export function changeStarter(page: Page, version: number | null): string {
  const which = version === null ? "" : `, version ${version}`;
  return `About the page "${page.title}" (${page.name}${which}): I'd like to change `;
}

/** A starter for asking an agent to make a page. */
export const NEW_PAGE_STARTER = "Please build a small page for me. It's about ";

/** Skills that teach an agent to build pages. */
export const isPageSkill = (skill: Pick<Skill, "name">) =>
  /\b(site|page|pages|website)\b/i.test(skill.name.replace(/-/g, " "));

/** Agents that have a page-building skill, and are ones the owner can talk to. */
export function pageBuilders(agents: Agent[], skills: Skill[]): Agent[] {
  const ids = new Set(skills.filter(isPageSkill).map((s) => s.id));
  return agents.filter((a) => a.directChat && a.skills.some((id) => ids.has(id)));
}
