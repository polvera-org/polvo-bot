import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { ProhibitIcon } from "@phosphor-icons/react/dist/csr/Prohibit";
import { EGRESS_DAYS_MAX } from "@polvo/shared";
import { Badge, Icon, NavRow, RowGroup, SegmentedControl, Select, Toolbar } from "@polvo/ui";
import { useState } from "react";

import { useSpaceEgress, type SpaceEgress } from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { formatStamp } from "../../lib/dates";
import { connectsWords, hostPort, refusalWords, runsWords } from "../../lib/work";
import "./settings.css";

/** How far back the list goes. Rows older than 30 days are gone. */
export const EGRESS_DAY_OPTIONS = [1, 7, 14, EGRESS_DAYS_MAX].map((d) => ({
  value: String(d),
  label: d === 1 ? "Last day" : `Last ${d} days`,
}));

/** "63 connections · 4 runs · last Nov 22, 14:05". */
export const egressLine = (h: SpaceEgress): string =>
  `${connectsWords(h.connects)} · ${runsWords(h.runs)} · last ${formatStamp(h.lastAt)}`;

/**
 * Route `/settings/security` (agent-computer design 10): where the space's agents' network went,
 * the last 7 days by default, most connections first, with the refused ones on their own. Host
 * names only; the proxy never sees a path, a query or a body. Read-only, open to any member.
 */
export function SecuritySettings() {
  const [days, setDays] = useState(7);
  const [scope, setScope] = useState<"all" | "refused">("all");
  const egress = useSpaceEgress({ days, refused: scope === "refused" });
  const span = EGRESS_DAY_OPTIONS.find((o) => o.value === String(days))?.label.toLowerCase();

  return (
    <PageScaffold title="Security" back="/settings">
      <div className="set-pad">
      <p className="set-lede">
        Every host your agents&apos; computers connected to, and the ones the network refused.
        Only host names are kept, never what was sent.
      </p>
      <Toolbar role="group" aria-label="Filter the list">
        <SegmentedControl
          aria-label="Which hosts"
          size="sm"
          value={scope}
          onValueChange={(v) => setScope(v === "refused" ? "refused" : "all")}
          options={[
            { value: "all", label: "All hosts" },
            { value: "refused", label: "Refused" },
          ]}
        />
        <Select
          aria-label="How far back"
          options={EGRESS_DAY_OPTIONS}
          value={String(days)}
          onChange={(v) => setDays(Number(v))}
        />
      </Toolbar>
      <QueryView
        query={egress}
        label="the network log"
        empty={{
          icon: <Icon icon={scope === "refused" ? ProhibitIcon : GlobeIcon} size={32} />,
          title: scope === "refused" ? `Nothing refused in the ${span}` : `No connections in the ${span}`,
          description:
            scope === "refused"
              ? "Every connection your agents tried was allowed."
              : "Agents that run with a computer show up here once they reach the network.",
        }}
      >
        {(items) => (
          <RowGroup
            title={scope === "refused" ? "Refused hosts" : "Hosts"}
            aside={String(items.length)}
            data-testid="space-egress"
          >
            {items.map((h) => (
              <NavRow
                key={`${h.host}:${h.port}:${h.allowed}`}
                label={<span className="set-mono">{hostPort(h)}</span>}
                description={egressLine(h)}
                trailing={
                  h.allowed ? null : (
                    <Badge variant="danger" dot>
                      Refused: {refusalWords(h.reason)}
                    </Badge>
                  )
                }
              />
            ))}
          </RowGroup>
        )}
      </QueryView>
      </div>
    </PageScaffold>
  );
}
