import { useToast } from "@polvo/ui";
import { useState } from "react";

import {
  ApiError,
  useAgents,
  useAutomations,
  useMarket,
  useUpdatePlugin,
  type Plugin,
} from "../../api";
import { hasImpact, impactOf, joinNames, type Impact } from "./model";

export interface SwitchOff {
  plugin: Plugin;
  impact: Impact;
}

/**
 * Switch a plugin on or off for this space, with what it costs. Off asks first when agents or
 * automations rely on it (and keeps the settings either way); otherwise it happens at once with
 * Undo. On says what it brought. The plugin's page and the installed cards share it, so the two
 * never disagree. `update` is the caller's `useUpdatePlugin`, so a page that also saves settings
 * has one mutation, not two.
 */
export function usePluginSwitch(all: Plugin[], update: ReturnType<typeof useUpdatePlugin>) {
  const { toast } = useToast();
  const agents = useAgents();
  const automations = useAutomations();
  const market = useMarket();
  const [confirmOff, setConfirmOff] = useState<SwitchOff | null>(null);

  const apply = (plugin: Plugin, next: boolean) => {
    const toAdd = next
      ? plugin.contributes.bundles
          .map((id) => market.data?.find((e) => e.id === id))
          .filter((e) => e && !e.installed)
          .map((e) => e?.name ?? "")
      : [];
    update.mutate(
      { id: plugin.id, patch: { enabled: next } },
      {
        onSuccess: (dto) => {
          setConfirmOff(null);
          if (!next) {
            const lost = impactOf(
              plugin,
              all,
              agents.data ?? [],
              automations.data ?? [],
            ).automations;
            toast({
              title: `${plugin.name} is off`,
              description:
                lost.length > 0
                  ? `${lost.length === 1 ? "1 automation was" : `${lost.length} automations were`} switched off with it.`
                  : "Your settings are kept.",
              action: { label: "Undo", onClick: () => apply(plugin, true) },
            });
            return;
          }
          const health = dto.status.health;
          const added = toAdd.length > 0 ? ` Added ${joinNames(toAdd)}.` : "";
          if (health && health.status !== "ok")
            toast({
              title: `${plugin.name} is on, but it needs attention`,
              description: `${health.message}${added}`,
              variant: "warning",
              duration: 8000,
            });
          else
            toast({
              title: `${plugin.name} is on`,
              description: added.trim() || undefined,
              variant: "success",
            });
        },
        onError: (err) => {
          setConfirmOff(null);
          toast({
            title: err instanceof ApiError ? err.message : `Couldn't change ${plugin.name}.`,
            description: "Nothing changed.",
            variant: "danger",
          });
        },
      },
    );
  };

  /** What the switch does: ask first only when switching off would take something with it. */
  const toggle = (plugin: Plugin, next: boolean) => {
    if (!next) {
      const impact = impactOf(plugin, all, agents.data ?? [], automations.data ?? []);
      if (hasImpact(impact)) {
        setConfirmOff({ plugin, impact });
        return;
      }
    }
    apply(plugin, next);
  };

  return {
    toggle,
    apply,
    confirmOff,
    closeConfirm: () => setConfirmOff(null),
    /**
     * True while a switch is waiting on the server. Every switch is held, not only the one
     * clicked: the cards share one mutation, and a second mutate while the first is in flight
     * drops the first call's callbacks (its toast or Undo). One at a time keeps each answer.
     */
    switching: update.isPending,
  };
}
