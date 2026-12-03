import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { WarningIcon } from "@phosphor-icons/react/dist/csr/Warning";
import { Banner, Button, Icon, RowGroup, SkeletonList, StatusPill, useToast } from "@polvo/ui";
import { useState } from "react";

import { useCheckPluginHealth, type Plugin } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { ConnectProgram } from "../../components/programs/ConnectProgram";
import {
  useProgramPlugins,
  type ProgramState,
} from "../../components/programs/usePrograms";
import { joinNames, PluginIcon } from "../plugins/model";
import "./settings.css";

/** How a program is paid for, in the owner's words, where its plugin asks (the Billing setting). */
export function payWords(p: Plugin): string | null {
  if (!p.settings.fields.some((f) => f.key === "billing")) return null;
  return p.state.config.billing === "subscription" ? "Uses your plan" : "Pay for what you use";
}

/** The home row's value: "Claude Code, ready", or that nothing is. */
export function connectionValue(programs: ProgramState[]): { ready: boolean; words: string } {
  const ready = programs.filter((p) => p.status === "ready");
  if (ready.length > 0)
    return { ready: true, words: `${joinNames(ready.map((p) => p.plugin.name))}, ready` };
  return { ready: false, words: "Not connected" };
}

/**
 * Route `/settings/ai`: what the agents think with, whether it works, and how it is paid for.
 * One row per program switched on in this space, each with its state in words; one that is not
 * ready shows the connect piece in place, the same one setup shows. A ready program's row opens
 * its plugin page for everything else. The programs switched off are one row away, on Plugins.
 */
export function AiSettings() {
  const { programs, isPending, isError, refetch } = useProgramPlugins();
  const check = useCheckPluginHealth();
  const { toast } = useToast();
  const [checking, setChecking] = useState(false);
  const on = programs.filter((p) => p.plugin.state.enabled);
  const off = programs.filter((p) => !p.plugin.state.enabled);
  const connecting = on.some((p) => p.status !== "ready");

  const again = async () => {
    setChecking(true);
    try {
      await Promise.all(on.map((p) => check.mutateAsync(p.plugin.id)));
      toast({ title: "Checked again", variant: "success" });
    } catch {
      toast({ title: "Couldn't check. Try again.", variant: "danger" });
    } finally {
      setChecking(false);
    }
  };

  return (
    <PageScaffold
      title="AI connection"
      back="/settings"
      description="The program your agents think with. Without one they can't answer."
    >
      {isPending ? (
        <SkeletonList label="Loading the programs" rows={2} />
      ) : isError ? (
        <Banner
          tone="danger"
          title="Couldn't load the programs."
          action={
            <Button size="sm" onClick={refetch}>
              Try again
            </Button>
          }
        />
      ) : (
        <>
          <RowGroup title="Programs">
            {on.length === 0 ? (
              <div className="set-pad">
                <p className="set-lede">
                  No program is switched on in this space, so your agents cannot answer yet.
                </p>
              </div>
            ) : null}
            {on.map((p) =>
              p.status === "ready" ? (
                <ReadyRow key={p.plugin.id} program={p} />
              ) : (
                <div key={p.plugin.id} className="set-pad set-program">
                  <div className="set-program__head">
                    <span className="set-program__name">{p.plugin.name}</span>
                    <StatusPill tone="needs" size="xs">
                      Needs you
                    </StatusPill>
                    {/* Not ready is not off: it still runs with these approvals once it can. */}
                    {p.worksWithoutAsking ? <WorksWithoutAsking /> : null}
                  </div>
                  <ConnectProgram pluginId={p.plugin.id} />
                </div>
              ),
            )}
            <LinkRow
              to="/plugins"
              icon={<Icon icon={PuzzlePieceIcon} />}
              label={on.length === 0 ? "Switch a program on" : "Use another program"}
              description={off.length > 0 ? joinNames(off.map((p) => p.plugin.name)) : undefined}
            />
          </RowGroup>
          {!connecting && on.length > 0 ? (
            <div>
              <Button
                variant="secondary"
                size="sm"
                leadingIcon={<Icon icon={ArrowClockwiseIcon} size={16} />}
                loading={checking}
                onClick={() => void again()}
              >
                Check again
              </Button>
            </div>
          ) : null}
        </>
      )}
    </PageScaffold>
  );
}

/** A program that works: its name, how it is paid for, Ready, and what it does without asking. */
function ReadyRow({ program: p }: { program: ProgramState }) {
  const pay = payWords(p.plugin);
  return (
    <LinkRow
      to={`/plugins/${encodeURIComponent(p.plugin.id)}`}
      icon={<PluginIcon id={p.plugin.id} icon={p.plugin.icon} size={20} />}
      label={p.plugin.name}
      description={
        <span className="set-program__lines">
          {pay ? <span>{pay}</span> : null}
          <StatusPill tone="done" size="xs">
            {p.words}
          </StatusPill>
          {p.worksWithoutAsking ? <WorksWithoutAsking /> : null}
        </span>
      }
    />
  );
}

/**
 * Approvals on "Approve automatically" live under Advanced on the plugin page: named on the
 * program's row in words, ready or not, so it is never on and out of sight.
 */
function WorksWithoutAsking() {
  return (
    <span className="set-program__warn">
      <Icon icon={WarningIcon} size={14} /> Works without asking you first
    </span>
  );
}
