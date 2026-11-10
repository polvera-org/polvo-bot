import { Badge, Button, ListGroup, ListRow, Property, PropertyList, useToast } from "@polvo/ui";
import { useParams } from "react-router";

import { usePage, usePublishPage, useUnpublishPage } from "../../api";
import { QueryView } from "../../components/QueryView";
import { formatStamp } from "../../lib/dates";
import { signals } from "../../lib/signals";
import { PAGE_STATUS } from "./PagesPage";
import { PageScaffold } from "../../components/PageScaffold";

const DEPLOY_VARIANT = { building: "accent", ready: "neutral", failed: "danger" } as const;

/** Route `/pages/:pageName`: deploys, newest first; publish a ready one or take the page down. */
export function PageDetail() {
  const { pageName = "" } = useParams();
  const page = usePage(pageName);
  const publish = usePublishPage();
  const unpublish = useUnpublishPage();
  const toast = useToast();
  const fail = () => toast.toast({ title: "That didn't work. Try again.", variant: "danger" });

  const live = page.data?.status === "live";
  return (
    <PageScaffold
      title={page.data?.title ?? "Page"}
      subtitle={page.data?.name}
      back="/pages"
      actions={
        live ? (
          <Button
            variant="secondary"
            size="sm"
            loading={unpublish.isPending}
            onClick={() => unpublish.mutate(pageName, { onError: fail })}
          >
            Unpublish
          </Button>
        ) : null
      }
    >
      <QueryView
        query={page}
        label="this page"
        empty={{ title: "Page not found" }}
        isEmpty={() => false}
      >
        {(p) => (
          <>
            <PropertyList>
              <Property label="Status">
                <Badge variant={PAGE_STATUS[p.status].variant} dot>
                  {PAGE_STATUS[p.status].label}
                </Badge>
              </Property>
              <Property label="Address">{p.liveUrl ?? p.target.url}</Property>
              <Property label="Published">
                {p.publishedAt ? formatStamp(p.publishedAt) : "Never"}
              </Property>
            </PropertyList>
            <ListGroup title="Deploys" sticky={false}>
              {p.deploys.map((d) => (
                <ListRow
                  key={d.id}
                  title={d.version ? `Version ${d.version}` : "Build"}
                  subtitle={d.changeSummary ?? formatStamp(d.createdAt)}
                  signals={signals(
                    d.live && (
                      <Badge key="l" variant="success">
                        Live
                      </Badge>
                    ),
                    <Badge key="s" variant={DEPLOY_VARIANT[d.status]}>
                      {d.status}
                    </Badge>,
                  )}
                  trailing={
                    d.status === "ready" && !d.live && d.version ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={publish.isPending}
                        onClick={() =>
                          publish.mutate(
                            { name: p.name, version: d.version ?? 0 },
                            { onError: fail },
                          )
                        }
                      >
                        Publish
                      </Button>
                    ) : undefined
                  }
                />
              ))}
            </ListGroup>
          </>
        )}
      </QueryView>
    </PageScaffold>
  );
}
