import { Badge, Button, ListGroup, ListRow, useToast } from "@polvo/ui";
import { Store } from "lucide-react";

import { ApiError, useInstallMarketEntry, useMarket, type MarketEntry } from "../../api";
import { QueryView } from "../../components/QueryView";
import { PageScaffold } from "../../components/PageScaffold";

const KIND_TITLE: Record<MarketEntry["kind"], string> = {
  agent: "Agents",
  skill: "Skills",
  automation: "Automations",
};

/** Route `/market`: ready-made agents, skills and automations to install into this space. */
export function MarketPage() {
  const market = useMarket();
  const install = useInstallMarketEntry();
  const toast = useToast();
  return (
    <PageScaffold
      title="Marketplace"
      back="/settings"
      description="Ready-made agents, skills and routines. Adding one copies it into this space; you can change it afterwards."
    >
      <QueryView
        query={market}
        label="the market"
        empty={{ icon: <Store />, title: "Nothing listed yet" }}
      >
        {(list) => {
          const kinds = [...new Set(list.map((e) => e.kind))];
          return kinds.map((kind) => (
            <ListGroup key={kind} title={KIND_TITLE[kind]} sticky={false}>
              {list
                .filter((e) => e.kind === kind)
                .map((e) => (
                  <ListRow
                    key={e.id}
                    title={e.name}
                    subtitle={e.summary}
                    signals={[<Badge key="v">v{e.version}</Badge>]}
                    trailing={
                      e.installed ? (
                        <Badge variant="success">Installed</Badge>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={install.isPending && install.variables === e.id}
                          onClick={() =>
                            install.mutate(e.id, {
                              onSuccess: () =>
                                toast.toast({ title: `Installed ${e.name}`, variant: "success" }),
                              onError: (err) =>
                                toast.toast({
                                  title:
                                    err instanceof ApiError ? err.message : "Couldn't install it.",
                                  variant: "danger",
                                }),
                            })
                          }
                        >
                          Install
                        </Button>
                      )
                    }
                  />
                ))}
            </ListGroup>
          ));
        }}
      </QueryView>
    </PageScaffold>
  );
}
