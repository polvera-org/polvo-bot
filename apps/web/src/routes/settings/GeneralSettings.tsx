import { MonitorIcon } from "@phosphor-icons/react/dist/csr/Monitor";
import { MoonIcon } from "@phosphor-icons/react/dist/csr/Moon";
import { SunIcon } from "@phosphor-icons/react/dist/csr/Sun";
import {
  Button,
  FormField,
  FormStack,
  Icon,
  Input,
  RowGroup,
  SegmentedControl,
  Select,
  useToast,
  type ThemeMode,
} from "@polvo/ui";
import { useMemo, useState, type FormEvent } from "react";

import { ApiError, useRenameSpace, useSpaceSettings, useUpdateSpaceSettings } from "../../api";
import { LeadAvatar } from "../../components/LeadAvatar";
import { LeaveGuard } from "../../components/LeaveGuard";
import { PageScaffold } from "../../components/PageScaffold";
import { applyTheme, resolvedTheme, useTheme } from "../../state/theme";
import { useActiveSpace } from "../../state/useActiveSpace";
import "./settings.css";

/** Every time zone this browser knows, as {value, label}; `extra` is kept even if unknown. */
export function timeZoneOptions(extra: string[] = []): { value: string; label: string }[] {
  let zones: string[] = [];
  try {
    zones =
      (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.(
        "timeZone",
      ) ?? [];
  } catch {
    zones = [];
  }
  const all = new Set([...zones, ...extra.filter(Boolean)]);
  if (all.size === 0) all.add("UTC");
  return [...all]
    .sort((a, b) => a.localeCompare(b))
    .map((z) => ({ value: z, label: z.replace(/_/g, " ").replace(/\//g, " / ") }));
}

const deviceZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
};

/**
 * Route `/settings/general`: how polvo looks on this device (applies at once, with a preview) and
 * two facts about the space: its name and the time zone its schedules run in.
 */
export function GeneralSettings() {
  const { space } = useActiveSpace();
  const rename = useRenameSpace();
  const settings = useSpaceSettings();
  const updateSettings = useUpdateSpaceSettings();
  const mode = useTheme();
  const { toast } = useToast();
  const [name, setName] = useState<string | null>(null);
  const [zone, setZone] = useState<string | null>(null);

  const savedName = space?.name ?? "";
  const savedZone = settings.data?.timezone ?? "";
  const nameValue = name ?? savedName;
  const zoneValue = zone ?? savedZone;
  const nameEmpty = nameValue.trim() === "";
  const nameDirty = name !== null && name.trim() !== savedName;
  const zoneDirty = zone !== null && zone !== savedZone;
  const dirty = nameDirty || zoneDirty;
  const saving = rename.isPending || updateSettings.isPending;

  const zones = useMemo(() => timeZoneOptions([savedZone]), [savedZone]);
  const here = deviceZone();

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!space || !dirty || nameEmpty) return;
    try {
      if (nameDirty) await rename.mutateAsync({ id: space.id, name: nameValue.trim() });
      if (zoneDirty) await updateSettings.mutateAsync({ timezone: zoneValue });
      setName(null);
      setZone(null);
      toast({ title: "Saved", variant: "success" });
    } catch (err) {
      toast({
        title: err instanceof ApiError ? err.message : "Couldn't save that. Your changes are kept.",
        variant: "danger",
      });
    }
  }

  const resolved = resolvedTheme(mode);
  return (
    <PageScaffold
      title="General"
      back="/settings"
      footer={
        dirty ? (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setName(null);
                setZone(null);
              }}
            >
              Discard
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={nameEmpty}
              onClick={() => void save()}
            >
              Save changes
            </Button>
          </>
        ) : undefined
      }
    >
      <RowGroup title="Appearance" note="This is for this device only.">
        <div className="set-pad">
          <FormField label="Theme" description="Light, dark, or whatever your device is set to.">
            <SegmentedControl
              aria-label="Theme"
              value={mode}
              onValueChange={(v) => applyTheme(v as ThemeMode)}
              options={[
                { value: "system", label: "Device", icon: <Icon icon={MonitorIcon} /> },
                { value: "light", label: "Light", icon: <Icon icon={SunIcon} /> },
                { value: "dark", label: "Dark", icon: <Icon icon={MoonIcon} /> },
              ]}
            />
          </FormField>
          {/* A piece of a chat in the live theme, printed on the page: Polvo's words on the
              paper, yours in a bubble. No frame around it. */}
          <div className="set-preview" aria-label={`Preview, ${resolved} theme`} role="group">
            <p className="set-preview__bubble set-preview__bubble--agent">
              <LeadAvatar size={28} />
              <span>Morning. The digest is ready.</span>
            </p>
            <p className="set-preview__bubble set-preview__bubble--own">
              Lovely, send it to Slack.
            </p>
            <p className="set-preview__caption">
              {mode === "system" ? `Following your device: ${resolved}` : `Showing ${resolved}`}
            </p>
          </div>
        </div>
      </RowGroup>

      <RowGroup title="This space">
        <FormStack onSubmit={(e) => void save(e)} className="set-pad">
          <Input
            label="Name"
            value={nameValue}
            maxLength={80}
            error={name !== null && nameEmpty ? "Give the space a name." : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          <Select
            label="Time zone"
            hint="Automations run on this clock: “every morning at 8” means 8 here."
            options={zones}
            value={zoneValue}
            disabled={settings.isPending || settings.isError}
            placeholder={settings.isError ? "Couldn't load the time zone" : "Choose a time zone"}
            onChange={setZone}
          />
          {here && zoneValue !== here ? (
            <div>
              <Button variant="ghost" size="sm" onClick={() => setZone(here)}>
                Use this device’s time zone ({here.replace(/_/g, " ")})
              </Button>
            </div>
          ) : null}
        </FormStack>
      </RowGroup>
      <LeaveGuard dirty={dirty} />
    </PageScaffold>
  );
}
