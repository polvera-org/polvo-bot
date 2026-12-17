import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { Badge, Banner, Button, Icon, Switch, useToast } from "@polvo/ui";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";

import {
  useCheckPluginHealth,
  useMarket,
  usePlugins,
  useUpdatePlugin,
  type Plugin,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { isProgramPlugin, programState } from "../../components/programs/usePrograms";
import { QueryView } from "../../components/QueryView";
import { Section } from "../../components/Section";
import { WarnLine } from "../../components/WarnLine";
import { Catalog } from "../market/Catalog";
import { CATALOG_ID } from "../market/lib";
import { SwitchOffDialog } from "./Dialogs";
import { markOf, PluginIcon, plural } from "./model";
import { usePluginSwitch } from "./useSwitch";
import "./plugins.css";

/**
 * One installed plugin, as a card: its icon, its name with an honest mark for how it is doing in
 * this space, one line on what it adds (or, when it needs attention, why), then the two things
 * you can do with it: the gear opens its page to set it up, the switch turns it on or off here.
 * Switching it off deletes nothing: its settings and keys are kept.
 */
function PluginCard({
  plugin,
  switching,
  busy,
}: {
  plugin: Plugin;
  switching: ReturnType<typeof usePluginSwitch>;
  busy: boolean;
}) {
  const m = markOf(plugin);
  const nameId = `plugin-card-${plugin.id}`;
  const on = plugin.state.enabled;
  return (
    <article className="plugin-card" data-mark={m.mark} aria-labelledby={nameId}>
      <div className="plugin-card__top">
        <span className="plugin-card__icon" aria-hidden="true">
          <PluginIcon id={plugin.id} icon={plugin.icon} />
        </span>
        <h3 id={nameId} className="plugin-card__name">
          {plugin.name}
        </h3>
        <div className="plugin-card__acts">
          {/* A link drawn as the kit's ghost IconButton: the gear is an address, not an action. */}
          <Link
            to={`/plugins/${plugin.id}`}
            className="polvo-button polvo-button--ghost polvo-icon-button polvo-icon-button--md plugin-card__gear"
            aria-label={`Configure ${plugin.name}`}
            title={`Configure ${plugin.name}`}
          >
            <span className="polvo-button__icon" aria-hidden="true">
              <Icon icon={GearSixIcon} />
            </span>
          </Link>
          <Switch
            aria-label={plugin.name}
            checked={on}
            disabled={busy}
            onCheckedChange={(next) => switching.toggle(plugin, next)}
          />
        </div>
      </div>
      <p className="plugin-card__line">
        <Badge dot variant={m.badge}>
          {m.label}
        </Badge>
        <span className="plugin-card__what">{m.reason ?? plugin.summary}</span>
      </p>
      {/* A harness on "Approve automatically" says so on its card, ready or not, so it is never
          on and out of sight (approvals live under Advanced on its page). */}
      {isProgramPlugin(plugin) && programState(plugin).worksWithoutAsking ? (
        <div className="plugin-card__warn">
          <WarnLine>Works without asking you first</WarnLine>
        </div>
      ) : null}
    </article>
  );
}

/** One part of Installed: a small heading (with an action at its end), then cards. */
function InstalledGroup({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="plugins-group" aria-labelledby={id}>
      <header className="plugins-group__head">
        <h3 id={id} className="plugins-group__title polvo-label">
          {title}
        </h3>
        {action}
      </header>
      {children}
    </section>
  );
}

/**
 * Asks the server to check every harness that is on again, at once, and says how it went. The
 * same check a harness's own page has, for all of them.
 */
function CheckHarnessesAgain({ on }: { on: Plugin[] }) {
  const check = useCheckPluginHealth();
  const { toast } = useToast();
  const [checking, setChecking] = useState(false);
  const again = async () => {
    setChecking(true);
    try {
      await Promise.all(on.map((p) => check.mutateAsync(p.id)));
      toast({ title: "Checked again", variant: "success" });
    } catch {
      toast({ title: "Couldn't check. Try again.", variant: "danger" });
    } finally {
      setChecking(false);
    }
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      leadingIcon={<Icon icon={ArrowClockwiseIcon} size={16} />}
      loading={checking}
      onClick={() => void again()}
    >
      Check again
    </Button>
  );
}

/**
 * Route `/plugins`: the installed plugins as cards, each with a way in and a switch, then the
 * marketplace of ready-made agents, skills and routines. Installed has two parts: the harnesses
 * first (the programs agents think with, `isProgramPlugin`, as setup reads them), with Check again
 * for the ones that are on; then every other plugin. A harness that is not ready is marked on its
 * card, and its gear opens its page, where it is installed and signed in. A link that opens a
 * group of the shelf (`?show=agents`) scrolls down to it once both have loaded, so nothing moves
 * it after.
 */
export function PluginsPage() {
  const plugins = usePlugins();
  const update = useUpdatePlugin();
  const list = plugins.data ?? [];
  const switching = usePluginSwitch(list, update);
  const confirm = switching.confirmOff;
  const market = useMarket();
  const [params] = useSearchParams();
  const toCatalog = useRef(params.has("show"));
  useEffect(() => {
    if (!toCatalog.current || !plugins.isSuccess || !market.isSuccess) return;
    toCatalog.current = false;
    document.getElementById(CATALOG_ID)?.scrollIntoView?.({ block: "start" });
  }, [plugins.isSuccess, market.isSuccess]);

  return (
    <PageScaffold
      title="Plugins"
      back="/settings"
      description="Add-ons that give your agents new abilities, and ready-made agents, skills and routines to add. They all come with the app."
    >
      <QueryView
        query={plugins}
        label="plugins"
        empty={{
          icon: <Icon icon={PuzzlePieceIcon} size={40} weight="regular" />,
          title: "No plugins here",
          description: "Plugins come with the app. If none show up, reload the page.",
        }}
      >
        {(list) => {
          const marks = new Map(list.map((p) => [p.id, markOf(p)]));
          const needing = list.filter(
            (p) => p.state.enabled && marks.get(p.id)?.mark === "attention",
          );
          // A plugin that needs attention comes first, then the ones that are on, then the rest.
          const rank = (p: Plugin) =>
            marks.get(p.id)?.mark === "attention" ? 0 : p.state.enabled ? 1 : 2;
          const sorted = [...list].sort((a, b) => rank(a) - rank(b));
          const harnesses = sorted.filter(isProgramPlugin);
          const others = sorted.filter((p) => !isProgramPlugin(p));
          const harnessesOn = harnesses.filter((p) => p.state.enabled);
          const cardsOf = (group: Plugin[]) => (
            <div className="plugins-installed">
              {group.map((p) => (
                <PluginCard
                  key={p.id}
                  plugin={p}
                  switching={switching}
                  busy={switching.switching}
                />
              ))}
            </div>
          );
          return (
            <div className="plugins-page">
              {needing.length > 0 ? (
                <Banner
                  tone="warning"
                  title={
                    needing.length === 1
                      ? `${needing[0]?.name} needs attention`
                      : `${plural(needing.length, "plugin")} need attention`
                  }
                >
                  {needing.length === 1
                    ? marks.get(needing[0]?.id ?? "")?.reason
                    : "Open the ones marked below to see what is wrong and how to fix it."}
                </Banner>
              ) : null}

              <Section id="installed" title="Installed">
                {harnesses.length > 0 ? (
                  <InstalledGroup
                    title="Harnesses"
                    action={
                      harnessesOn.length > 0 ? <CheckHarnessesAgain on={harnessesOn} /> : null
                    }
                  >
                    {harnessesOn.length === 0 ? (
                      <p className="plugins-group__note">
                        No program is switched on in this space, so your agents cannot answer yet.
                        Switch one on below.
                      </p>
                    ) : null}
                    {cardsOf(harnesses)}
                  </InstalledGroup>
                ) : null}
                {others.length > 0 ? (
                  <InstalledGroup title="Other">{cardsOf(others)}</InstalledGroup>
                ) : null}
              </Section>
            </div>
          );
        }}
      </QueryView>

      <Catalog />

      {confirm ? (
        <SwitchOffDialog
          plugin={confirm.plugin}
          impact={confirm.impact}
          busy={update.isPending}
          onClose={switching.closeConfirm}
          onConfirm={() => switching.apply(confirm.plugin, false)}
        />
      ) : null}
    </PageScaffold>
  );
}
