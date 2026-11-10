import { Badge, ListGroup, ListRow } from "@polvo/ui";
import { FileText } from "lucide-react";
import { useNavigate } from "react-router";

import { usePages, type Page } from "../../api";
import { QueryView } from "../../components/QueryView";
import { relativeDay } from "../../lib/dates";
import { PageScaffold } from "../../components/PageScaffold";

export const PAGE_STATUS: Record<
  Page["status"],
  { label: string; variant: "success" | "neutral" | "warning" }
> = {
  live: { label: "Live", variant: "success" },
  draft: { label: "Draft", variant: "neutral" },
  unpublished: { label: "Unpublished", variant: "warning" },
};

/** Route `/pages`: static pages agents built and you published. */
export function PagesPage() {
  const pages = usePages();
  const navigate = useNavigate();
  return (
    <PageScaffold
      title="Pages"
      description="Web pages your agents built. Nothing goes live until you publish it."
    >
      <QueryView
        query={pages}
        label="pages"
        empty={{
          icon: <FileText />,
          title: "No pages yet",
          description: "Ask an agent to build one.",
        }}
      >
        {(list) => (
          <ListGroup title={`${list.length} pages`} sticky={false}>
            {list.map((p) => (
              <ListRow
                key={p.id}
                title={p.title}
                subtitle={p.liveUrl ?? p.name}
                signals={[
                  <Badge key="s" variant={PAGE_STATUS[p.status].variant} dot>
                    {PAGE_STATUS[p.status].label}
                    {p.liveVersion ? ` v${p.liveVersion}` : ""}
                  </Badge>,
                ]}
                trailing={<span className="text-muted">{relativeDay(p.updatedAt)}</span>}
                onClick={() => void navigate(`/pages/${encodeURIComponent(p.name)}`)}
              />
            ))}
          </ListGroup>
        )}
      </QueryView>
    </PageScaffold>
  );
}
