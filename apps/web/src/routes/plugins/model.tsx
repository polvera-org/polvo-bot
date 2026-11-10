import { BinocularsIcon } from "@phosphor-icons/react/dist/csr/Binoculars";
import { CursorIcon } from "@phosphor-icons/react/dist/csr/Cursor";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { SlackLogoIcon } from "@phosphor-icons/react/dist/csr/SlackLogo";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { Icon, type BadgeVariant, type IconGlyph } from "@polvo/ui";
import { Fragment, type ReactNode } from "react";

import type { Agent, Automation, Plugin } from "../../api";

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
  return { mark: "working", label: "Working", badge: "success" };
}

/**
 * One Phosphor glyph per plugin that ships: a terminal for the program, a pointer for Cursor,
 * Phosphor's own Slack mark, binoculars for research. Any other plugin is a puzzle piece. These
 * are plain marks from the icon set, never a drawn logo.
 */
const PLUGIN_GLYPH = new Map<string, IconGlyph>([
  ["claude", TerminalWindowIcon],
  ["cursor", CursorIcon],
  ["slack", SlackLogoIcon],
  ["research", BinocularsIcon],
]);

/**
 * A plugin's icon, the same on the list and on its page: printed on the page with no tile, at
 * the size and weight of the landing page's Connections list.
 */
export function PluginIcon({ id, size = 28 }: { id: string; size?: number }) {
  return (
    <Icon
      icon={PLUGIN_GLYPH.get(id) ?? PuzzlePieceIcon}
      size={size}
      weight={size >= 28 ? "regular" : "bold"}
    />
  );
}

/** Text with `code` spans: the server writes commands between backticks. */
export function Rich({ text }: { text: string }): ReactNode {
  return text.split(/(`[^`]+`)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={i} className="plugin__code">
        {part.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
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
