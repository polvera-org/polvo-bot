import { Banner, RowGroup, Badge } from "@polvo/ui";
import { Blocks, Store } from "lucide-react";

import { usePlugins, type Plugin } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { markOf, PluginIcon, plural } from "./model";
import "./plugins.css";

/** One row: what the plugin adds, and an honest mark for how it is doing in this space. */
function PluginRow({ plugin }: { plugin: Plugin }) {
  const m = markOf(plugin);
  return (
    <LinkRow
      to={`/plugins/${plugin.id}`}
      icon={<PluginIcon id={plugin.id} />}
      label={plugin.name}
      description={
        m.reason ? <span className="plugin-row__reason">{m.reason}</span> : plugin.summary
      }
      value={
        <Badge dot variant={m.badge}>
          {m.label}
        </Badge>
      }
    />
  );
}

/** Route `/plugins`: what this space has switched on, what it adds, and which need a look. */
export function PluginsPage() {
  const plugins = usePlugins();
  return (
    <PageScaffold
      title="Plugins"
      back="/settings"
      description="Add-ons that give your agents new abilities. They come with the app: all you do here is switch them on or off for this space."
    >
      <QueryView
        query={plugins}
        label="plugins"
        empty={{
          icon: <Blocks />,
          title: "No plugins here",
          description: "Plugins come with the app. If none show up, reload the page.",
        }}
      >
        {(list) => {
          const marks = new Map(list.map((p) => [p.id, markOf(p)]));
          const on = list
            .filter((p) => p.state.enabled)
            .sort(
              (a, b) =>
                Number(marks.get(b.id)?.mark === "attention") -
                Number(marks.get(a.id)?.mark === "attention"),
            );
          const off = list.filter((p) => !p.state.enabled);
          const needing = on.filter((p) => marks.get(p.id)?.mark === "attention");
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

              {on.length > 0 ? (
                <RowGroup title="Switched on" aside={on.length}>
                  {on.map((p) => (
                    <PluginRow key={p.id} plugin={p} />
                  ))}
                </RowGroup>
              ) : (
                <p className="plugins-page__quiet">
                  Nothing is switched on in this space yet. Open one below to see what it adds.
                </p>
              )}

              {off.length > 0 ? (
                <RowGroup title="Switched off" aside={off.length}>
                  {off.map((p) => (
                    <PluginRow key={p.id} plugin={p} />
                  ))}
                </RowGroup>
              ) : null}

              <RowGroup note="Plugins give agents new abilities. Ready-made agents, skills and routines live in the marketplace.">
                <LinkRow
                  to="/market"
                  icon={<Store size={20} aria-hidden />}
                  label="Marketplace"
                  description="Ready-made agents, skills and routines to add"
                />
              </RowGroup>
            </div>
          );
        }}
      </QueryView>
    </PageScaffold>
  );
}
