import { Button } from "@polvo/ui";

import { canPretendMarketStates, usePretendMarketState, type MarketDemoScenario } from "../../api";
import { Disclosure } from "../../components/Disclosure";

const STATES: { id: MarketDemoScenario; label: string }[] = [
  { id: "empty", label: "Nothing added yet" },
  { id: "some", label: "A few added" },
  { id: "update", label: "Scout has a newer version" },
  { id: "edited-update", label: "A skill you changed has a newer version" },
  { id: "needs-plugin", label: "Support Triage needs Slack, which is off" },
  { id: "add-fails", label: "The next add fails" },
  { id: "all", label: "Everything added" },
];

/** Only while the demo data is on: put this space in each state the marketplace can show. Gone with the mock. */
export function DemoStates() {
  const pretend = usePretendMarketState();
  if (!canPretendMarketStates()) return null;
  return (
    <Disclosure summary="Demo states">
      <div className="mk-demo">
        <p className="mk-muted">
          Demo data only. This changes what is in the space, to try every message on this screen.
          Reset demo data in Settings puts it all back.
        </p>
        <div className="mk-actions">
          {STATES.map((s) => (
            <Button
              key={s.id}
              loading={pretend.isPending && pretend.variables === s.id}
              onClick={() => pretend.mutate(s.id)}
            >
              {s.label}
            </Button>
          ))}
        </div>
      </div>
    </Disclosure>
  );
}
