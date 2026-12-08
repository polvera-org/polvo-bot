import {
  AgentAvatar,
  Banner,
  Button,
  FormStack,
  Input,
  NavRow,
  RowGroup,
  SegmentedControl,
  Select,
  Sheet,
  useToast,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";

import {
  ApiError,
  useAgents,
  useBudget,
  useUpdateAgent,
  useUpdateBudget,
  type Agent,
  type Budget,
} from "../../api";
import { AdvancedDisclosure } from "../../components/Disclosure";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { money, monthlyOf, monthName, weeklyOf } from "./shared";
import "./settings.css";

const PRESETS = [5, 10, 25, 50, 100, 250, 500];
const NONE = "none";
const CUSTOM = "custom";

export { monthlyOf, weeklyOf };

/** How close the month is to a limit, in words as well as colour. */
export function standing(spent: number, limit: number | null): "free" | "ok" | "near" | "over" {
  if (limit === null) return "free";
  if (limit <= 0) return spent > 0 ? "over" : "ok";
  const r = spent / limit;
  return r >= 1 ? "over" : r >= 0.8 ? "near" : "ok";
}

const limitText = (n: number | null, per = "") => (n === null ? "No limit" : `${money(n)}${per}`);

/** The space limits one tap away. Anything else, "No limit" included, is behind "Other…". */
export const SPACE_PRESETS = [25, 50, 100] as const;
const OTHER = "other";

/** Which of the space's choices a saved limit is: a preset, or "other" (never rewritten). */
export const spaceChoiceOf = (limit: number | null): string =>
  limit !== null && (SPACE_PRESETS as readonly number[]).includes(limit) ? String(limit) : OTHER;

/** How many of the limits under Advanced are set: a single job, and each agent's own. */
export const advancedLimitsSet = (b: Pick<Budget, "perRunLimitUsd">, agents: Agent[]): number =>
  (b.perRunLimitUsd === null ? 0 : 1) + agents.filter((a) => a.weeklyLimitUsd != null).length;

interface LimitTarget {
  title: string;
  description: string;
  current: number | null;
  save: (next: number | null) => Promise<unknown>;
}

/**
 * Route `/settings/budgets` ("Spending"): what was spent this month as one calm picture, and the
 * limits where agents stop and ask. No token counts anywhere. The space's monthly limit is one tap
 * ($25, $50, $100) or "Other…", where every amount and "No limit" (a real choice) still are. The
 * single job's and each agent's limits wait under Advanced.
 */
export function BudgetSettings() {
  const budget = useBudget();
  const agents = useAgents();
  const updateBudget = useUpdateBudget();
  const updateAgent = useUpdateAgent();
  const { toast } = useToast();
  const [target, setTarget] = useState<LimitTarget | null>(null);

  const spaceTarget = (b: Budget): LimitTarget => ({
    title: "Limit for the whole space",
    description: "All your agents together, each month. When it is reached they stop and ask you.",
    current: b.monthlyLimitUsd,
    save: (n) => updateBudget.mutateAsync({ monthlyLimitUsd: n }),
  });
  const jobTarget = (b: Budget): LimitTarget => ({
    title: "Limit for a single job",
    description: "The most one piece of work may cost before the agent stops and asks you.",
    current: b.perRunLimitUsd,
    save: (n) => updateBudget.mutateAsync({ perRunLimitUsd: n }),
  });
  const agentTarget = (a: Agent): LimitTarget => ({
    title: `Limit for ${a.name}`,
    description: `The most ${a.name} may spend each month. Without one, the space's limit applies.`,
    current: monthlyOf(a.weeklyLimitUsd ?? null),
    save: (n) => updateAgent.mutateAsync({ id: a.id, patch: { weeklyLimitUsd: weeklyOf(n) } }),
  });

  return (
    <PageScaffold
      title="Spending"
      back="/settings"
      description="What your agents have spent, and where they stop and ask you before spending more."
    >
      <QueryView query={budget} label="the budget" isEmpty={() => false} empty={{ title: "" }}>
        {(b) => {
          const list = agents.data ?? [];
          const byAgent = (b.byAgent ?? [])
            .map((s) => ({ ...s, agent: list.find((a) => a.id === s.agentId) }))
            .filter((s) => s.agent);
          const top = Math.max(0, ...byAgent.map((s) => s.spentUsd));
          const st = standing(b.spentThisMonthUsd, b.monthlyLimitUsd);
          const pct =
            b.monthlyLimitUsd && b.monthlyLimitUsd > 0
              ? Math.min(100, (b.spentThisMonthUsd / b.monthlyLimitUsd) * 100)
              : 0;
          return (
            <>
              <RowGroup title={`Spent in ${monthName()}`}>
                <div className="set-spend">
                  <div className="set-spend__figure">
                    <span
                      className="set-spend__amount"
                      aria-label={`${money(b.spentThisMonthUsd)} spent this month`}
                    >
                      {money(b.spentThisMonthUsd)}
                    </span>
                    <span className="set-spend__of">
                      {b.monthlyLimitUsd === null
                        ? "No limit for the space"
                        : `of ${money(b.monthlyLimitUsd)} for the space`}
                    </span>
                  </div>
                  {b.monthlyLimitUsd !== null ? (
                    <div
                      className="set-bar"
                      role="progressbar"
                      aria-label="Spent against the space's limit"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(pct)}
                    >
                      <div
                        className={`set-bar__fill ${st === "over" ? "set-bar__fill--over" : st === "near" ? "set-bar__fill--warn" : ""}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  ) : null}
                  {st === "over" ? (
                    <Banner tone="danger" title="The space's limit is reached.">
                      Agents stop and ask you before they spend more.
                    </Banner>
                  ) : st === "near" ? (
                    <Banner tone="warning" title="Close to the space's limit.">
                      Agents will stop and ask you when they reach it.
                    </Banner>
                  ) : null}
                  {b.estimated ? (
                    <p className="set-lede">Some of these amounts are estimates.</p>
                  ) : null}
                  <p className="set-lede">
                    Work paid for by a subscription (Billing in the settings of the plugin an
                    agent runs on) counts $0 here. Paid tools it uses still count.
                  </p>
                </div>
              </RowGroup>

              {byAgent.length > 0 ? (
                <RowGroup title="Who spent it">
                  {byAgent.map(({ agent, spentUsd }) => (
                    <div className="set-who" key={agent?.id}>
                      <AgentAvatar seed={agentSeed(agent)} size="sm" />
                      <span className="set-who__name">{agent?.name}</span>
                      <span className="set-who__amount">{money(spentUsd)}</span>
                      <div className="set-bar" aria-hidden>
                        <div
                          className="set-bar__fill"
                          style={{ width: `${top > 0 ? (spentUsd / top) * 100 : 0}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </RowGroup>
              ) : b.spentThisMonthUsd === 0 ? (
                <p className="set-lede">Nothing spent yet this month.</p>
              ) : null}

              <RowGroup
                title="Where agents stop and ask"
                note="At a limit an agent pauses and asks in its chat. You can let it carry on or leave it stopped. Nothing is lost."
              >
                <div className="set-pad set-limit">
                  <span className="set-limit__label" aria-hidden>
                    Whole space, per month
                  </span>
                  <SegmentedControl
                    aria-label="Whole space, per month"
                    options={[
                      ...SPACE_PRESETS.map((n) => ({ value: String(n), label: money(n) })),
                      { value: OTHER, label: "Other…" },
                    ]}
                    value={spaceChoiceOf(b.monthlyLimitUsd)}
                    onValueChange={(v) => {
                      if (v === OTHER) return setTarget(spaceTarget(b));
                      const next = Number(v);
                      updateBudget.mutate(
                        { monthlyLimitUsd: next },
                        {
                          onSuccess: () =>
                            toast({ title: `Limit set to ${money(next)}`, variant: "success" }),
                          onError: (err) =>
                            toast({
                              title:
                                err instanceof ApiError
                                  ? err.message
                                  : "Couldn't save the limit. Try again.",
                              variant: "danger",
                            }),
                        },
                      );
                    }}
                  />
                </div>
                {spaceChoiceOf(b.monthlyLimitUsd) === OTHER ? (
                  // Saved as picked: an amount off the presets is shown, never rounded to one.
                  <NavRow
                    label={`Other… · ${limitText(b.monthlyLimitUsd, " a month")}`}
                    description="All your agents together"
                    value="Change"
                    onClick={() => setTarget(spaceTarget(b))}
                  />
                ) : null}
              </RowGroup>

              <AdvancedDisclosure changed={advancedLimitsSet(b, list)}>
                <div className="set-advanced">
                  <RowGroup aria-label="A single job">
                    <NavRow
                      label="A single job"
                      description="One piece of work, from start to finish"
                      value={limitText(b.perRunLimitUsd)}
                      onClick={() => setTarget(jobTarget(b))}
                    />
                  </RowGroup>
                  {list.length > 0 ? (
                    <RowGroup
                      title="Per agent, per month"
                      note="Optional. An agent with no limit follows the space's."
                    >
                      {list.map((a) => (
                        <NavRow
                          key={a.id}
                          icon={<AgentAvatar seed={agentSeed(a)} size="sm" />}
                          label={a.name}
                          value={limitText(monthlyOf(a.weeklyLimitUsd ?? null))}
                          onClick={() => setTarget(agentTarget(a))}
                        />
                      ))}
                    </RowGroup>
                  ) : null}
                </div>
              </AdvancedDisclosure>
            </>
          );
        }}
      </QueryView>
      <LimitSheet target={target} onClose={() => setTarget(null)} />
    </PageScaffold>
  );
}

function LimitSheet({ target, onClose }: { target: LimitTarget | null; onClose: () => void }) {
  const { toast } = useToast();
  const [choice, setChoice] = useState<string | null>(null);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const currentChoice =
    target === null
      ? NONE
      : target.current === null
        ? NONE
        : PRESETS.includes(target.current)
          ? String(target.current)
          : CUSTOM;
  const picked = choice ?? currentChoice;
  const customValue =
    custom !== ""
      ? custom
      : picked === CUSTOM && target?.current != null
        ? String(target.current)
        : "";

  const close = () => {
    setChoice(null);
    setCustom("");
    setError(undefined);
    onClose();
  };

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!target) return;
    let next: number | null;
    if (picked === NONE) next = null;
    else if (picked === CUSTOM) {
      const n = Number(customValue.replace(",", "."));
      if (!Number.isFinite(n) || n < 0 || customValue.trim() === "") {
        setError("Write an amount in dollars, like 40.");
        return;
      }
      next = Math.round(n * 100) / 100;
    } else next = Number(picked);
    setBusy(true);
    try {
      await target.save(next);
      toast({
        title: next === null ? "No limit now" : `Limit set to ${money(next)}`,
        variant: "success",
      });
      close();
    } catch (err) {
      toast({
        title: err instanceof ApiError ? err.message : "Couldn't save the limit. Try again.",
        variant: "danger",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={target !== null}
      onClose={close}
      title={target?.title ?? "Limit"}
      description={target?.description}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            Save limit
          </Button>
        </>
      }
    >
      <FormStack onSubmit={(e) => void submit(e)}>
        <Select
          label="Stop and ask at"
          options={[
            { value: NONE, label: "No limit" },
            ...PRESETS.map((n) => ({ value: String(n), label: money(n) })),
            { value: CUSTOM, label: "Another amount…" },
          ]}
          value={picked}
          onChange={(v) => {
            setChoice(v);
            setError(undefined);
          }}
        />
        {picked === CUSTOM ? (
          <Input
            label="Amount in dollars"
            inputMode="decimal"
            value={customValue}
            error={error}
            autoFocus
            onChange={(e) => {
              setCustom(e.target.value);
              setError(undefined);
            }}
          />
        ) : null}
      </FormStack>
    </Sheet>
  );
}
