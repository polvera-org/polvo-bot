import { useParams } from "react-router";

import { usePlugins } from "../../api";
import { ComingSoon } from "../../components/ComingSoon";

/** Route `/plugins/:pluginId`: what a plugin adds, what it needs, its settings. */
export function PluginDetail() {
  const { pluginId = "" } = useParams();
  const plugin = (usePlugins().data ?? []).find((p) => p.id === pluginId);
  return (
    <ComingSoon step="ui-plugins" title={plugin?.name ?? "Plugin"} back="/plugins">
      What this plugin adds to the space, what it needs from you, and its settings.
    </ComingSoon>
  );
}
