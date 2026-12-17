import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { ProhibitIcon } from "@phosphor-icons/react/dist/csr/Prohibit";
import { EGRESS_DAYS_MAX } from "@polvo/shared";
import { Badge, Icon, NavRow, RowGroup, SegmentedControl, Select, Switch, Toolbar, useToast } from "@polvo/ui";
import { useState } from "react";

import {
  errorMessage,
  useIsolation,
  useSpaceEgress,
  useSpaceSettings,
  useTrustedHosts,
  useUpdateSpaceSettings,
  type IsolationReport,
  type SpaceEgress,
  type TrustedHost,
} from "../../api";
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

type ReportLine = IsolationReport["lines"][number] | NonNullable<IsolationReport["computerLines"]>[number];

const lineRow = (l: ReportLine) => (
  <NavRow
    key={l.id}
    label={l.name}
    description={l.reason}
    trailing={
      <Badge variant={l.ok ? "success" : "danger"} dot>
        {l.ok ? "Pass" : "Fail"}
      </Badge>
    }
  />
);

/** "Passed", "Failed", or why the walls were not tested. */
export function wallsAside(r: IsolationReport): string {
  if (r.status === "passed") return "Passed";
  if (r.status === "failed") return "Failed";
  if (r.status === "not_applicable") return "Not applicable";
  return "Not run";
}

/**
 * The walls' self-test as the running server holds it, with the agent's computer lines as their
 * own group (a failure there shuts the computer only). Owner only: for anyone else the API says
 * no, and nothing shows.
 */
export function IsolationReportView({ report }: { report: IsolationReport }) {
  const computer = report.computerLines ?? [];
  return (
    <>
      <RowGroup title="Walls" aside={wallsAside(report)} data-testid="isolation-walls">
        {report.lines.map(lineRow)}
        {report.reason ? <NavRow label="Why" description={report.reason} /> : null}
      </RowGroup>
      <RowGroup
        title="Agent's computer"
        aside={
          !report.computerOn
            ? "Off"
            : computer.length === 0
              ? "Not run"
              : computer.every((l) => l.ok)
                ? "Passed"
                : "Failed"
        }
        data-testid="isolation-computer"
      >
        {!report.computerOn ? (
          <NavRow
            label="The computer is off"
            description="The server runs without POLVO_COMPUTER, so no agent gets a computer."
          />
        ) : computer.length === 0 ? (
          <NavRow label="Not tested yet" description="The checks run when the server starts." />
        ) : (
          <>
            {computer.map(lineRow)}
            {computer.every((l) => l.ok) ? null : (
              <NavRow
                label="No run gets the computer"
                description="A check above failed, so the computer stays shut until it passes."
              />
            )}
          </>
        )}
      </RowGroup>
    </>
  );
}

/** "10.0.0.5:22", "[fd7a::1]:22": the entry as it is written, port always shown. */
export const trustedTarget = (h: TrustedHost): string =>
  `${h.host.includes(":") ? `[${h.host}]` : h.host}:${h.port}`;

/**
 * `POLVO_EGRESS_TRUSTED_HOSTS` (#761), read-only: it is set in the server's configuration, never
 * here. The space's owner only: for anyone else the API says no, and nothing shows.
 */
export function TrustedHostsView({ items }: { items: readonly TrustedHost[] }) {
  return (
    <RowGroup title="Trusted hosts" aside={String(items.length)} data-testid="trusted-hosts">
      {items.length === 0 ? (
        <NavRow
          label="No trusted hosts"
          description="Agents reach public hosts on port 443 only. To let them reach a machine of yours, list it as host:port in POLVO_EGRESS_TRUSTED_HOSTS in the server's configuration."
        />
      ) : (
        <>
          {items.map((h) => (
            <NavRow key={trustedTarget(h)} label={<span className="set-mono">{trustedTarget(h)}</span>} />
          ))}
          <NavRow
            label="Set in the server's configuration"
            description="Every run may reach these hosts on these ports, private addresses included, with its network on or off. A run tricked by what it reads can too."
          />
        </>
      )}
    </RowGroup>
  );
}

function ProductionSwitch() {
  const settings = useSpaceSettings();
  const update = useUpdateSpaceSettings();
  const { toast } = useToast();
  if (!settings.data) return null;
  return (
    <RowGroup title="Production branches">
      <div className="set-pad">
        <Switch
          label="Protect production branches"
          description="On, an agent cannot push to a production branch or merge a pull request through Polvo. Off, it can when its GitHub key and GitHub allow it. The key stays on the host either way."
          checked={settings.data.protectProduction}
          disabled={update.isPending}
          onCheckedChange={(v) =>
            update.mutate(
              { protectProduction: v },
              {
                onError: (err) =>
                  toast({
                    title: errorMessage(err, "Couldn't change that. Try again."),
                    variant: "danger",
                  }),
              },
            )
          }
        />
      </div>
    </RowGroup>
  );
}

/**
 * Route `/settings/security` (agent-computer design 10): where the space's agents' network went,
 * the last 7 days by default, most connections first, with the refused ones on their own. Host
 * names only; the proxy never sees a path, a query or a body. The production switch is open to
 * any member to read. Only the owner can change it.
 */
export function SecuritySettings() {
  const [days, setDays] = useState(7);
  const [scope, setScope] = useState<"all" | "refused">("all");
  const egress = useSpaceEgress({ days, refused: scope === "refused" });
  const isolation = useIsolation();
  const trusted = useTrustedHosts();
  const span = EGRESS_DAY_OPTIONS.find((o) => o.value === String(days))?.label.toLowerCase();

  return (
    <PageScaffold title="Network and safety checks" back="/settings/advanced">
      <div className="set-pad">
      <ProductionSwitch />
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
      {trusted.data ? <TrustedHostsView items={trusted.data} /> : null}
      {isolation.data ? <IsolationReportView report={isolation.data} /> : null}
      </div>
    </PageScaffold>
  );
}
