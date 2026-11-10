import { Badge, ListGroup, ListRow, Switch, useToast } from "@polvo/ui";
import { Blocks } from "lucide-react";

import { ApiError, usePlugins, useUpdatePlugin } from "../../api";
import { QueryView } from "../../components/QueryView";
import { signals } from "../../lib/signals";
import { PageScaffold } from "../../components/PageScaffold";

/** Route `/plugins`: what this space has switched on. Enabling may install bundled agents. */
export function PluginsPage() {
  const plugins = usePlugins();
  const update = useUpdatePlugin();
  const toast = useToast();
  return (
    <PageScaffold
      title="Plugins"
      back="/settings"
      description="Extra abilities for this space: the programs agents think with, places they can post, steps for automations. Switch on what you use."
    >
      <QueryView
        query={plugins}
        label="plugins"
        empty={{ icon: <Blocks />, title: "No plugins installed" }}
      >
        {(list) => (
          <ListGroup title={`${list.length} plugins`} sticky={false}>
            {list.map((p) => (
              <ListRow
                key={p.id}
                title={p.name}
                subtitle={p.summary}
                signals={signals(
                  <Badge key="v">v{p.version}</Badge>,
                  p.needsCredentials.length > 0 && (
                    <Badge key="c" variant="warning">
                      Needs a credential
                    </Badge>
                  ),
                )}
                trailing={
                  <Switch
                    aria-label={`${p.state.enabled ? "Disable" : "Enable"} ${p.name}`}
                    checked={p.state.enabled}
                    onCheckedChange={(enabled) =>
                      update.mutate(
                        { id: p.id, patch: { enabled } },
                        {
                          onError: (err) =>
                            toast.toast({
                              title:
                                err instanceof ApiError
                                  ? err.message
                                  : "Couldn't change the plugin.",
                              variant: "danger",
                            }),
                        },
                      )
                    }
                  />
                }
              />
            ))}
          </ListGroup>
        )}
      </QueryView>
    </PageScaffold>
  );
}
