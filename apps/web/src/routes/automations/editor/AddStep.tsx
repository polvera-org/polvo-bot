// "Add a step": what can come next, in the owner's words, with the step that asks first marked.
import {
  AgentAvatar,
  Badge,
  Banner,
  Icon,
  NavRow,
  RowGroup,
  Sheet,
  type IconGlyph,
} from "@polvo/ui";
import type { ReactNode } from "react";

import { LinkRow } from "../../../components/LinkRow";
import { STEP_ICONS } from "../parts";
import { useEditor } from "./context";
import { addOptions, type AddOption } from "./model/steps";

const ICON: Record<string, IconGlyph> = {
  "core.wait_approval": STEP_ICONS.ok,
  "core.send_message": STEP_ICONS.message,
  "core.branch": STEP_ICONS.branch,
  "core.call_tool": STEP_ICONS.tool,
  "preset.publish_page": STEP_ICONS.publish,
};
const iconFor = (o: AddOption): ReactNode => {
  if (o.type === "core.prompt_agent") return <AgentAvatar seed="ask" size="sm" />;
  const glyph =
    ICON[o.key] ??
    (o.type.startsWith("slack.")
      ? STEP_ICONS.slack
      : o.type.startsWith("research.")
        ? STEP_ICONS.research
        : STEP_ICONS.tool);
  return <Icon icon={glyph} />;
};

export function AddStepSheet({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (o: AddOption) => void;
}) {
  const api = useEditor();
  const options = addOptions(api.catalog);
  const groups = [...new Set(options.map((o) => o.group))];
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Add a step"
      description="It goes where you pressed add. You can move it after."
    >
      {api.full ? (
        <Banner tone="warning" title="This automation is as big as one can be">
          It has {api.catalog.limits.nodes} steps already. Remove one, or start a second automation
          for the rest.
        </Banner>
      ) : (
        <div className="aed-add">
          {groups.map((g) => (
            <RowGroup key={g} title={g === "Steps" ? undefined : g} headingLevel={3}>
              {options
                .filter((o) => o.group === g)
                .map((o) => (
                  <NavRow
                    key={o.key}
                    icon={iconFor(o)}
                    label={o.label}
                    description={o.hint}
                    trailing={
                      o.asksFirst ? <Badge variant="warning">Asks you first</Badge> : undefined
                    }
                    onClick={() => onPick(o)}
                  />
                ))}
            </RowGroup>
          ))}
          {(api.catalog.unavailable ?? []).length > 0 ? (
            <RowGroup title="More steps come with plugins" headingLevel={3}>
              {(api.catalog.unavailable ?? []).map((u) => (
                <LinkRow
                  key={u.pluginId}
                  icon={iconFor({ type: `${u.pluginId}.`, key: u.pluginId } as AddOption)}
                  label={u.pluginName}
                  description={u.reason}
                  to={`/plugins/${u.pluginId}`}
                />
              ))}
            </RowGroup>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}
