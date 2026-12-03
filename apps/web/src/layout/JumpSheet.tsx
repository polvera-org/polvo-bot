import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { AgentAvatar, EmptyState, Icon, Input, Sheet } from "@polvo/ui";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useAgents, useAutomations, usePages, useThreads } from "../api";
import { useAgentStatus } from "../api/agentProfile";
import { LinkRow } from "../components/LinkRow";
import { agentSeed } from "../lib/agents";
import { ALL_DESTINATIONS } from "./destinations";
import { PLACES } from "./places";
import { faceOfThread } from "./status";

interface Jump {
  id: string;
  group: string;
  label: string;
  hint?: string;
  to: string;
  icon: ReactNode;
  /** Lowercase text the query is matched against. */
  haystack: string;
}

const GROUP_ORDER = ["Chats", "Automations", "Pages", "Go to"];

/** Everything you can jump to, built from what the app already loaded. */
function useJumps(): Jump[] {
  const threads = useThreads().data ?? [];
  const agents = useAgents().data ?? [];
  const automations = useAutomations().data ?? [];
  const pages = usePages().data ?? [];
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
  for (const p of pages) {
    jumps.push({
      id: `page-${p.name}`,
      group: "Pages",
      label: p.title || p.name,
      to: `/pages/${encodeURIComponent(p.name)}`,
      icon: <Icon icon={FileTextIcon} />,
      haystack: `${p.title} ${p.name}`.toLowerCase(),
    });
  }
  for (const place of PLACES) {
    jumps.push({
      id: `place-${place.id}`,
      group: "Go to",
      label: place.label,
      to: place.to,
      icon: <Icon icon={place.icon} />,
      haystack: place.label.toLowerCase(),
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

function Results({
  query,
  inputRef,
  onPick,
}: {
  query: string;
  inputRef: { current: HTMLElement | null };
  /** A result was chosen (also when it is the screen you are already on). */
  onPick: () => void;
}) {
  const jumps = useJumps();
  const list = useRef<HTMLDivElement>(null);
  const shown = jumps.filter((j) => matchesQuery(j.haystack, query));
  // With nothing typed, the sheet is a map of the app, not a dump of every page.
  const visible = query.trim() === "" ? shown.filter((j) => j.group !== "Pages") : shown;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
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
              <LinkRow key={j.id} to={j.to} icon={j.icon} label={j.label} description={j.hint} />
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
      links?.[0]?.click();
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
        </div>
        {open ? <Results query={query} inputRef={inputRef} onPick={close} /> : null}
      </div>
    </Sheet>
  );
}
