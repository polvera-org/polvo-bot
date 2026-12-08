import { BinocularsIcon } from "@phosphor-icons/react/dist/csr/Binoculars";
import { CursorIcon } from "@phosphor-icons/react/dist/csr/Cursor";
import { GithubLogoIcon } from "@phosphor-icons/react/dist/csr/GithubLogo";
import { PhoneCallIcon } from "@phosphor-icons/react/dist/csr/PhoneCall";
import { PlanetIcon } from "@phosphor-icons/react/dist/csr/Planet";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { SlackLogoIcon } from "@phosphor-icons/react/dist/csr/SlackLogo";
import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { Icon, type BadgeVariant, type IconGlyph } from "@polvo/ui";
import { Fragment, type ReactNode } from "react";

import type { Agent, Automation, Plugin } from "../../api";

import "./plugins.css";

/** What the owner sees about a plugin in this space: working, needs attention, or off. */
export type Mark = "working" | "attention" | "off";

export interface PluginMark {
  mark: Mark;
  /** The state mark's words. */
  label: string;
  badge: BadgeVariant;
  /** Why, when it needs attention. */
  reason?: string;
}

export function markOf(p: Plugin): PluginMark {
  if (!p.state.enabled) return { mark: "off", label: "Off", badge: "neutral" };
  const health = p.status.health;
  if (p.status.error)
    return {
      mark: "attention",
      label: "Needs attention",
      badge: "warning",
      reason: p.status.error,
    };
  if (health && health.status !== "ok")
    return {
      mark: "attention",
      label: "Needs attention",
      badge: "warning",
      reason: health.message,
    };
  // Calls into the plugin keep failing (the kernel's failure ledger): working, but not reliably.
  const failures = p.status.failures;
  if (p.status.state === "degraded" || failures?.degradedSince)
    return {
      mark: "attention",
      label: "Failing now and then",
      badge: "warning",
      reason: failures
        ? `${failures.count === 1 ? "1 call" : `${failures.count} calls`} failed in the last ${Math.round(failures.windowMs / 60_000)} minutes. The last one: ${failures.lastError}`
        : undefined,
    };
  return { mark: "working", label: "Working", badge: "success" };
}

/**
 * The Phosphor glyphs a manifest's `icon` may name (`manifest.icon`, K9). Any other name is a
 * puzzle piece. These are plain marks from the icon set, never a drawn logo.
 */
const ICON_GLYPH = new Map<string, IconGlyph>([
  ["terminal-window", TerminalWindowIcon],
  ["cursor", CursorIcon],
  ["slack-logo", SlackLogoIcon],
  ["binoculars", BinocularsIcon],
  ["github-logo", GithubLogoIcon],
  ["planet", PlanetIcon],
  ["phone-call", PhoneCallIcon],
  ["storefront", StorefrontIcon],
  ["puzzle-piece", PuzzlePieceIcon],
]);

/** For a server that does not send `icon` yet: the first-party plugins by id. */
const ID_GLYPH = new Map<string, IconGlyph>([
  ["claude", TerminalWindowIcon],
  ["cursor", CursorIcon],
  ["codex", TerminalWindowIcon],
  ["antigravity", PlanetIcon],
  ["pi", TerminalWindowIcon],
  ["slack", SlackLogoIcon],
  ["research", BinocularsIcon],
  ["elevenlabs", PhoneCallIcon],
]);

/**
 * A plugin's icon, the same on the list and on its page: printed on the page with no tile, at
 * the size and weight of the landing page's Connections list.
 */
export function PluginIcon({ id, icon, size = 28 }: { id: string; icon?: string; size?: number }) {
  return (
    <Icon
      icon={(icon ? ICON_GLYPH.get(icon) : undefined) ?? ID_GLYPH.get(id) ?? PuzzlePieceIcon}
      size={size}
      weight={size >= 28 ? "regular" : "bold"}
    />
  );
}

/** A web address in server text; punctuation that ends a sentence is left out. */
const URL_RE = /https?:\/\/[^\s`<>"]*[^\s`<>".,;:!?)\]'"]/g;

/** What a link shows: the host and the first path segment, never the query. */
export function linkLabel(url: string): string {
  try {
    const u = new URL(url);
    const first = u.pathname.split("/").find(Boolean);
    return first ? `${u.host}/${first}` : u.host;
  } catch {
    return url;
  }
}

function linked(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    out.push(text.slice(at, m.index));
    out.push(
      <a
        key={m.index}
        className="polvo-link"
        href={m[0]}
        title={m[0]}
        target="_blank"
        rel="noopener noreferrer"
      >
        {linkLabel(m[0])}
      </a>,
    );
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

/**
 * Text with `code` spans (the server writes commands between backticks) and links: a web address
 * shows as a short link, so a long one never pushes the page sideways.
 */
export function Rich({ text }: { text: string }): ReactNode {
  return (
    <span className="plugin__rich">
      {text.split(/(`[^`]+`)/g).map((part, i) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
          <code key={i} className="plugin__code">
            {part.slice(1, -1)}
          </code>
        ) : (
          <Fragment key={i}>{linked(part)}</Fragment>
        ),
      )}
    </span>
  );
}

/** Who loses what when a plugin goes off. */
export interface Impact {
  agents: Agent[];
  automations: Automation[];
  /** It is the last program agents think with that is on. */
  noProgramLeft: boolean;
}

export const isProgram = (p: Plugin) => p.contributes.harnesses.length > 0;

export function impactOf(
  plugin: Plugin,
  plugins: Plugin[],
  agents: Agent[],
  automations: Automation[],
): Impact {
  const program = isProgram(plugin);
  const others = plugins.some((p) => p.id !== plugin.id && p.state.enabled && isProgram(p));
  const noProgramLeft = program && plugin.state.enabled && !others;
  return {
    agents: program
      ? agents.filter((a) => a.harness === plugin.id || (noProgramLeft && !a.harness))
      : [],
    automations: automations.filter(
      (a) => a.enabled && a.nodes.some((n) => n.type.startsWith(`${plugin.id}.`)),
    ),
    noProgramLeft,
  };
}

export const hasImpact = (i: Impact) =>
  i.agents.length > 0 || i.automations.length > 0 || i.noProgramLeft;

/** "a, b and c". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "just now", "6 minutes ago", "2 hours ago", "yesterday". */
export function checkedAgo(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  return hours < 48 ? "yesterday" : `${Math.round(hours / 24)} days ago`;
}
