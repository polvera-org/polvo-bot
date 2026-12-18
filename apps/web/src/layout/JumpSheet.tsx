import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { AgentAvatar, EmptyState, Icon, Input, Sheet } from "@polvo/ui";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useAgents, useAutomations, useThreads } from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { LinkRow } from "../components/LinkRow";
import { agentSeed } from "../lib/agents";
import { ALL_DESTINATIONS } from "./destinations";
import { PLACES } from "./places";
import { useOpenChoices, type OpenChoice } from "./panes/OpenItems";
import { useStage } from "./panes/useStage";
import { faceOfThread } from "./status";

interface Jump {
  id: string;
  group: string;
  label: string;
  hint?: string;
  to: string;
  icon: ReactNode;
  /** A chat's content id (its thread): what "Open anything" puts in a tab or a split. */
  content?: string;
  /** Lowercase text the query is matched against. */
  haystack: string;
}

const GROUP_ORDER = ["Chats", "Automations", "Go to"];

/** Everything you can jump to, built from what the app already loaded. */
function useJumps(): Jump[] {
  const threads = useThreads().data ?? [];
  const agents = useAgents().data ?? [];
  const automations = useAutomations().data ?? [];
  const statuses = useAgentStatus().data ?? [];
  const paused = new Set(statuses.filter((s) => s.paused).map((s) => s.agentId));
  const agentOf = new Map(agents.map((a) => [a.id, a]));
  const routineIds = new Set(threads.map((t) => t.automationId).filter(Boolean));

  const jumps: Jump[] = [];
  for (const t of threads) {
    const agent = t.agentId ? agentOf.get(t.agentId) : undefined;
    if (t.kind === "agent" && agent?.directChat === false) continue;
    jumps.push({
      id: `thread-${t.id}`,
      group: "Chats",
      label: t.title,
      hint: t.kind === "routine" ? "Routine" : (agent?.job ?? undefined),
      to: `/chat/${t.id}`,
      content: t.id,
      icon:
        t.kind === "agent" ? (
          // The same face as in the chat list: who is busy, who needs you.
          <AgentAvatar
            seed={agentSeed(agent ?? { name: t.title, avatarSeed: null })}
            size={32}
            state={faceOfThread(t, t.agentId !== null && paused.has(t.agentId))}
          />
        ) : (
          <Icon icon={LightningIcon} />
        ),
      haystack: `${t.title} ${agent?.job ?? ""}`.toLowerCase(),
    });
  }
  for (const a of automations) {
    if (routineIds.has(a.id)) continue; // already listed under Chats
    jumps.push({
      id: `automation-${a.id}`,
      group: "Automations",
      label: a.name,
      hint: "Switched off",
      to: `/automations/${a.id}`,
      icon: <Icon icon={LightningIcon} />,
      haystack: a.name.toLowerCase(),
    });
  }
  for (const place of PLACES) {
    jumps.push({
      id: `place-${place.id}`,
      group: "Go to",
      label: place.label,
      to: place.to,
      icon: <Icon icon={place.icon} />,
      haystack: `${place.label} ${place.keywords ?? ""}`.toLowerCase(),
    });
  }
  // The settings, the pages behind Advanced included: tucked away is never unfindable.
  for (const d of ALL_DESTINATIONS) {
    jumps.push({
      id: `dest-${d.to}`,
      group: "Go to",
      label: d.label,
      hint: d.gloss,
      to: d.to,
      icon: <Icon icon={d.icon} />,
      haystack: `${d.label} ${d.gloss} ${d.keywords ?? ""}`.toLowerCase(),
    });
  }
  return jumps;
}

/** Every word of the query must appear somewhere in the entry. */
export function matchesQuery(haystack: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((w) => haystack.includes(w));
}

/** The keys that choose where a chat opens: Ctrl/Cmd splits right, Shift splits below. */
interface Chord {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/**
 * Where Enter puts a chat (blueprint 2.12): a new tab; with Ctrl/Cmd beside the active pane
 * (right); with Shift below it. A phone, or no tab to split beside, always gets a tab.
 */
export function targetOf(e: Chord, splits: boolean): OpenChoice {
  if (!splits) return "tab";
  if (e.ctrlKey || e.metaKey) return "right";
  return e.shiftKey ? "below" : "tab";
}

function Results({
  query,
  inputRef,
  onPick,
  activateRef,
}: {
  query: string;
  inputRef: { current: HTMLElement | null };
  /** A result was chosen (also when it is the screen you are already on). */
  onPick: () => void;
  /** Where the sheet's search box asks for the nth row to be chosen with a chord. */
  activateRef: { current: ((index: number, e: Chord) => boolean) | null };
}) {
  const jumps = useJumps();
  const list = useRef<HTMLDivElement>(null);
  const visible = jumps.filter((j) => matchesQuery(j.haystack, query));
  const { tabs, open } = useStage();
  const choices = useOpenChoices();
  const openNow = new Set(tabs.flatMap((t) => t.panes.flatMap((p) => p.content ?? [])));
  // The rows as drawn, group by group: the order the links are in.
  const rows = GROUP_ORDER.flatMap((group) => visible.filter((j) => j.group === group));

  /** Chooses row `index`. A chat opens where the chord says (false: not a chat, a link does it). */
  const choose = (index: number, e: Chord): boolean => {
    const content = rows[index]?.content;
    if (content === undefined) return false;
    open(content, targetOf(e, choices !== null));
    onPick();
    return true;
  };
  useLayoutEffect(() => {
    activateRef.current = choose;
    return () => {
      activateRef.current = null;
    };
  });

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Enter") {
      const links = Array.from(list.current?.querySelectorAll<HTMLElement>("a") ?? []);
      const at = links.indexOf(document.activeElement as HTMLElement);
      // Not a click: a chord on a link would open a browser tab.
      if (at >= 0 && choose(at, e)) e.preventDefault();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const links = Array.from(list.current?.querySelectorAll<HTMLElement>("a") ?? []);
    const at = links.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    if (e.key === "ArrowUp" && at <= 0) inputRef.current?.focus();
    else links[e.key === "ArrowDown" ? Math.min(at + 1, links.length - 1) : at - 1]?.focus();
  }

  if (visible.length === 0) {
    return (
      <EmptyState
        title={`Nothing called "${query.trim()}"`}
        description="Try an agent's name, or a word like budget or skills."
      />
    );
  }
  return (
    <div
      ref={list}
      className="jump__results"
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a")) onPick();
      }}
    >
      {GROUP_ORDER.map((group) => {
        const rows = visible.filter((j) => j.group === group);
        if (rows.length === 0) return null;
        return (
          <section key={group} className="jump__group" aria-label={group}>
            <h3 className="jump__group-title polvo-label">{group}</h3>
            {rows.map((j) => (
              <LinkRow
                key={j.id}
                to={j.to}
                icon={j.icon}
                label={j.label}
                description={j.hint}
                value={j.content !== undefined && openNow.has(j.content) ? "open" : undefined}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}

/**
 * Jump anywhere by name: an agent, a routine, a page, a setting. Opened by the search button at
 * the top of the chat list, or Ctrl/Cmd+K. A shortcut, never the only way to get somewhere.
 */
export function JumpSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const activateRef = useRef<((index: number, e: Chord) => boolean) | null>(null);
  const splits = useOpenChoices() !== null;

  function close() {
    setQuery("");
    onClose();
  }

  function onInputKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const links = body.current?.querySelectorAll<HTMLElement>(".jump__results a");
    if (e.key === "ArrowDown") {
      e.preventDefault();
      links?.[0]?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (!activateRef.current?.(0, e)) links?.[0]?.click();
    }
  }

  return (
    <Sheet
      open={open}
      onClose={close}
      title="Jump to"
      hideTitle
      size="md"
      padded={false}
      initialFocusRef={inputRef}
      className="jump"
    >
      <div ref={body}>
        <div className="jump__search">
          <Input
            ref={inputRef}
            aria-label="Jump to an agent, a page or a setting"
            placeholder="Jump to…"
            leadingIcon={<Icon icon={MagnifyingGlassIcon} />}
            value={query}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
          />
          {splits ? (
            <p className="jump__keys">
              <kbd>Enter</kbd> new tab · <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd> split right ·{" "}
              <kbd>Shift</kbd>+<kbd>Enter</kbd> split below
            </p>
          ) : null}
        </div>
        {open ? (
          <Results query={query} inputRef={inputRef} onPick={close} activateRef={activateRef} />
        ) : null}
      </div>
    </Sheet>
  );
}
