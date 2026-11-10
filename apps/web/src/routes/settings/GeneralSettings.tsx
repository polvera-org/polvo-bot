import {
  Button,
  ConfirmDialog,
  Input,
  SegmentedControl,
  useToast,
  type ThemeMode,
} from "@polvo/ui";
import { Monitor, Moon, Sun } from "lucide-react";
import { useState, type FormEvent } from "react";

import { canResetDemoData, useRenameSpace, useResetDemoData } from "../../api";
import { applyTheme, useTheme } from "../../state/theme";
import { useActiveSpace } from "../../state/useActiveSpace";
import { PageScaffold } from "../../components/PageScaffold";
import "./settings.css";

/** Route `/settings/general`: space name, theme, and (mock only) reset demo data. */
export function GeneralSettings() {
  const { space } = useActiveSpace();
  const rename = useRenameSpace();
  const reset = useResetDemoData();
  const mode = useTheme();
  const toast = useToast();
  const [name, setName] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const value = name ?? space?.name ?? "";

  function save(e: FormEvent) {
    e.preventDefault();
    if (!space || value.trim() === "" || value.trim() === space.name) return;
    rename.mutate(
      { id: space.id, name: value.trim() },
      {
        onSuccess: () => {
          setName(null);
          toast.toast({ title: "Space renamed", variant: "success" });
        },
        onError: () => toast.toast({ title: "Couldn't rename the space.", variant: "danger" }),
      },
    );
  }

  return (
    <PageScaffold title="General" back="/settings">
      <section className="settings-section">
        <h2 className="settings-section__title">Space</h2>
        <form className="inline-form" onSubmit={save}>
          <Input
            label="Name"
            value={value}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
          />
          <Button
            type="submit"
            className="inline-form__action"
            loading={rename.isPending}
            disabled={!space || value.trim() === "" || value.trim() === space.name}
          >
            Save
          </Button>
        </form>
      </section>
      <section className="settings-section">
        <h2 className="settings-section__title">Theme</h2>
        <p className="settings-section__text">Follows your system unless you pick one.</p>
        <SegmentedControl
          aria-label="Theme"
          value={mode}
          onValueChange={(v) => applyTheme(v as ThemeMode)}
          options={[
            { value: "system", label: "System", icon: <Monitor /> },
            { value: "light", label: "Light", icon: <Sun /> },
            { value: "dark", label: "Dark", icon: <Moon /> },
          ]}
        />
      </section>
      {canResetDemoData() ? (
        <section className="settings-section">
          <h2 className="settings-section__title">Demo data</h2>
          <p className="settings-section__text">
            This build runs on an in-browser mock. Resetting brings back the sample spaces, agents
            and chats and forgets everything you changed.
          </p>
          <div>
            <Button variant="danger" onClick={() => setConfirmReset(true)}>
              Reset demo data
            </Button>
          </div>
          <ConfirmDialog
            open={confirmReset}
            onClose={() => setConfirmReset(false)}
            onConfirm={() =>
              reset.mutate(undefined, {
                onSuccess: () => {
                  setConfirmReset(false);
                  toast.toast({ title: "Demo data reset", variant: "success" });
                },
              })
            }
            title="Reset demo data?"
            description="Every change you made in this browser is lost."
            confirmLabel="Reset"
            tone="danger"
            loading={reset.isPending}
          />
        </section>
      ) : null}
    </PageScaffold>
  );
}
