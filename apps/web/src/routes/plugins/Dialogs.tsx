import { ConfirmDialog } from "@polvo/ui";

import type { Plugin } from "../../api";
import { joinNames, plural, type Impact } from "./model";

/**
 * Before switching off something others rely on: who is affected, in plain words. A consent
 * surface: words and two buttons, no mascot. Nothing is deleted and it can be switched back on,
 * so the yes is ink, not flame.
 */
export function SwitchOffDialog({
  plugin,
  impact,
  busy,
  onClose,
  onConfirm,
}: {
  plugin: Plugin;
  impact: Impact | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const names = (list: { name: string }[]) => joinNames(list.map((x) => x.name));
  return (
    <ConfirmDialog
      open={impact !== null}
      onClose={onClose}
      onConfirm={onConfirm}
      loading={busy}
      title={`Switch off ${plugin.name}?`}
      description="Some of your agents and automations rely on it. Nothing is deleted."
      confirmLabel="Switch off"
      cancelLabel="Keep it on"
      tone="primary"
    >
      {impact ? (
        <ul className="plugin-impact">
          {impact.agents.length > 0 ? (
            <li>
              <strong>{plural(impact.agents.length, "agent")} will not answer:</strong>{" "}
              {names(impact.agents)}. They need {plugin.name}
              {impact.noProgramLeft && impact.agents.some((a) => !a.harness)
                ? " (some of them take whichever program is on)"
                : ""}
              . Pick another program for them, or switch it back on.
            </li>
          ) : null}
          {impact.noProgramLeft ? (
            <li>
              It is the only program switched on in this space. Until you switch another one on, no
              agent can answer.
            </li>
          ) : null}
          {impact.automations.length > 0 ? (
            <li>
              <strong>
                {plural(impact.automations.length, "automation")} will be switched off:
              </strong>{" "}
              {names(impact.automations)}. They stay off when you switch {plugin.name} back on. You
              turn them on again yourself.
            </li>
          ) : null}
          <li>Your settings and saved keys are kept.</li>
        </ul>
      ) : null}
    </ConfirmDialog>
  );
}
