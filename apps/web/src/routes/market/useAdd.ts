import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { useToast } from "@polvo/ui";

import {
  ApiError,
  listThreads,
  useInstallMarketEntry,
  type MarketEntry,
  type MarketInstallResult,
} from "../../api";
import { recordPath, sentence } from "./lib";

/** What the "welcome" strip says after something was added, and what to do next. */
export interface Moment {
  key: number;
  title: string;
  line: string | null;
  /** The octopuses that just joined. */
  agents: { seed: string; name: string }[];
  next: { label: string; to?: string; helloTo?: string } | null;
  /** Records that exist only because of this add: taking them back removes them. */
  undo: { entryId: string; ids: string[] }[];
}

let momentKey = 0;

/** Build the moment for one or several adds (the starters add several at once). */
export function momentFor(results: MarketInstallResult[], extra: { team?: number } = {}): Moment {
  const mains = results.map((r) => ({
    r,
    main: r.added.find((c) => c.id === r.id) ?? r.added[0],
  }));
  const agents = mains.filter((m) => m.r.kind === "agent");
  const broughtSkills = results.flatMap((r) =>
    r.added.filter((c) => c.kind === "skill" && !c.alreadyHad && c.id !== r.id),
  );
  const undo = results.map((r) => ({
    entryId: r.entry.id,
    ids: r.added.filter((c) => !c.alreadyHad).map((c) => c.id),
  }));
  const team = extra.team ? `They can hand work to each other now.` : null;
  const skillsLine =
    broughtSkills.length > 0
      ? `${broughtSkills.length === 1 ? "A skill" : `${broughtSkills.length} skills`} came along, so ${agents.length === 1 ? "it" : "they"} can start straight away.`
      : null;

  if (agents.length === mains.length && agents.length > 0) {
    const names = agents.map((m) => m.r.entry.name);
    const first = agents[0];
    return {
      key: ++momentKey,
      title: `${sentence(names)} ${names.length === 1 ? "joins" : "join"} your team.`,
      line: [skillsLine, team].filter(Boolean).join(" ") || null,
      agents: agents.map((m) => ({
        seed: m.r.entry.avatarSeed ?? m.r.entry.name,
        name: m.r.entry.name,
      })),
      next: first ? { label: `Say hello to ${first.r.entry.name}`, helloTo: first.r.id } : null,
      undo,
    };
  }
  const only = mains[0];
  const entry = only?.r.entry;
  if (!only || !entry) {
    return { key: ++momentKey, title: "Added.", line: null, agents: [], next: null, undo };
  }
  if (only.r.kind === "skill") {
    return {
      key: ++momentKey,
      title: `${entry.name} is ready.`,
      line: "No agent has it yet. Give it to one and they will use it when a task calls for it.",
      agents: [],
      next: { label: "Give it to an agent", to: recordPath("skill", only.r.id) },
      undo,
    };
  }
  const brought = results
    .flatMap((r) => r.added.filter((c) => c.kind === "agent" && !c.alreadyHad))
    .map((c) => c.name);
  return {
    key: ++momentKey,
    title: `${entry.name} is in Automations.`,
    line: `It is switched off. Open it to read what it does and switch it on.${brought.length ? ` ${sentence(brought)} joined your team to do it.` : ""}`,
    agents: [],
    next: { label: "Open it to switch it on", to: recordPath("automation", only.r.id) },
    undo,
  };
}

/** Open the conversation with an agent (the thread every agent has). */
export function useSayHello(): (agentId: string) => Promise<void> {
  const navigate = useNavigate();
  const { toast } = useToast();
  return useCallback(
    async (agentId: string) => {
      try {
        const threads = await listThreads();
        const t = threads.find((x) => x.kind === "agent" && x.agentId === agentId && x.isDefault !== false);
        if (t) void navigate(`/chat/${t.id}`);
        else void navigate(recordPath("agent", agentId));
      } catch {
        toast({ title: "Couldn't open the chat. Try again.", variant: "danger" });
      }
    },
    [navigate, toast],
  );
}

/** Add one entry. A failure says what happened, keeps the page as it was, and offers Try again. */
export function useAddEntry(onAdded?: (result: MarketInstallResult) => void) {
  const install = useInstallMarketEntry();
  const { toast } = useToast();
  const [pending, setPending] = useState<string | null>(null);

  async function add(entry: Pick<MarketEntry, "id" | "name">): Promise<MarketInstallResult | null> {
    setPending(entry.id);
    try {
      const res = await install.mutateAsync(entry.id);
      onAdded?.(res);
      return res;
    } catch (err) {
      toast({
        title: `Couldn't add ${entry.name}`,
        description:
          err instanceof ApiError ? err.message : "Something went wrong. Nothing was added.",
        variant: "danger",
        action: { label: "Try again", onClick: () => void add(entry) },
      });
      return null;
    } finally {
      setPending(null);
    }
  }
  return { add, pending };
}
