import { Button } from "@polvo/ui";

import { usePretendPluginState, type Plugin } from "../../api";
import { Disclosure } from "../../components/Disclosure";

/** The states a plugin can be in on this machine, to try by hand. Words match the mock's. */
const STATES: Record<string, { id: string; label: string }[]> = {
  claude: [
    { id: "ok", label: "Working" },
    { id: "not_installed", label: "Not installed" },
    { id: "not_signed_in", label: "Installed, not signed in" },
    { id: "try_fails", label: "Working, but Try it fails" },
  ],
  cursor: [
    { id: "ok", label: "Working" },
    { id: "not_installed", label: "Not installed" },
    { id: "not_signed_in", label: "Installed, not signed in" },
    { id: "try_fails", label: "Working, but Try it fails" },
  ],
  slack: [
    { id: "ok", label: "Connected" },
    { id: "connection_lost", label: "Connection lost" },
  ],
  research: [
    { id: "ok", label: "Working" },
    { id: "source_down", label: "A source is down" },
  ],
};

/**
 * Only while the demo data is on: pretend the machine is in another state, to see every message
 * this page can show. Gone with the mock.
 */
export function DemoStates({ plugin }: { plugin: Plugin }) {
  const pretend = usePretendPluginState();
  return (
    <Disclosure summary="Demo states">
      <div className="plugin-demo">
        <p className="plugin-demo__note">
          Demo data only. Pretend {plugin.name} is in another state on this machine, then look at
          the status above.
        </p>
        <div className="plugin-demo__buttons">
          {(STATES[plugin.id] ?? []).map((s) => (
            <Button key={s.id} onClick={() => pretend.mutate({ id: plugin.id, scenario: s.id })}>
              {s.label}
            </Button>
          ))}
          <Button
            variant="ghost"
            onClick={() => pretend.mutate({ id: plugin.id, forgetSecrets: true })}
          >
            Forget the saved keys
          </Button>
        </div>
      </div>
    </Disclosure>
  );
}
