import { ORCHESTRATION_DEFAULTS } from "@polvo/shared";
import { Badge, Banner, Button, FormStack, Input, RowGroup, SkeletonList, useToast } from "@polvo/ui";
import { useState, type FormEvent } from "react";

import { errorMessage, useSpaceSettings, useUpdateSpaceSettings } from "../../api";
import { LeaveGuard } from "../../components/LeaveGuard";
import { PageScaffold } from "../../components/PageScaffold";
import "./settings.css";

type Key = "mergeMaxLines" | "mergeMaxFiles" | "mergeMaxConflictFiles" | "maxChildren";

/** The four numbers, their bounds (the contract's) and their words. */
const FIELDS: { key: Key; label: string; hint: string; max: number; fallback: number }[] = [
  {
    key: "maxChildren",
    label: "Helpers per lead chat",
    hint: "How many children one lead chat may have working at once. 0 turns starting them off.",
    max: 20,
    fallback: ORCHESTRATION_DEFAULTS.maxChildren,
  },
  {
    key: "mergeMaxLines",
    label: "Most changed lines a lead merges on its own",
    hint: "Lines added plus removed. Bigger changes wait in your review queue.",
    max: 100_000,
    fallback: ORCHESTRATION_DEFAULTS.mergeMaxLines,
  },
  {
    key: "mergeMaxFiles",
    label: "Most changed files a lead merges on its own",
    hint: "Changes to more files wait in your review queue.",
    max: 1000,
    fallback: ORCHESTRATION_DEFAULTS.mergeMaxFiles,
  },
  {
    key: "mergeMaxConflictFiles",
    label: "Most conflicted files a lead fixes itself",
    hint: "With more files in conflict, the child fixes them in its own copy instead.",
    max: 100,
    fallback: ORCHESTRATION_DEFAULTS.mergeMaxConflictFiles,
  },
];

/** A whole number within bounds, or the reason it is not. */
function check(text: string, max: number): string | null {
  if (!/^\d+$/.test(text.trim())) return "Use a whole number, like 5.";
  const n = Number(text.trim());
  return n > max ? `At most ${max.toLocaleString("en-US")}.` : null;
}

/**
 * Route `/settings/leads`: what a lead agent may do without the owner. The limits are hard: a
 * lead cannot get past them, and what is over one waits in the review queue. Sensitive paths (CI,
 * migrations, package scripts) always wait there, whatever the numbers.
 */
export function LeadsSettings() {
  const settings = useSpaceSettings();
  const update = useUpdateSpaceSettings();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({});

  const saved = (k: Key, fallback: number) => String(settings.data?.[k] ?? fallback);
  const value = (k: Key, fallback: number) => draft[k] ?? saved(k, fallback);
  const errors = Object.fromEntries(
    FIELDS.map((f) => [f.key, draft[f.key] === undefined ? null : check(draft[f.key]!, f.max)]),
  ) as Record<Key, string | null>;
  const dirty = FIELDS.some(
    (f) => draft[f.key] !== undefined && draft[f.key]!.trim() !== saved(f.key, f.fallback),
  );
  const invalid = FIELDS.some((f) => errors[f.key] !== null);

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!dirty || invalid) return;
    const patch: Partial<Record<Key, number>> = {};
    // Only the numbers that changed: a field typed back to its saved value is not sent.
    for (const f of FIELDS) {
      const text = draft[f.key]?.trim();
      if (text !== undefined && text !== saved(f.key, f.fallback)) patch[f.key] = Number(text);
    }
    try {
      await update.mutateAsync(patch);
      setDraft({});
      toast({ title: "Saved", variant: "success" });
    } catch (err) {
      toast({ title: errorMessage(err, "Couldn't save that. Your changes are kept."), variant: "danger" });
    }
  }

  return (
    <PageScaffold
      title="Helpers and merging"
      back="/settings/advanced"
      description="A main agent can start helpers in the background and merge their work. These limits say how far it goes without you."
      footer={
        dirty ? (
          <>
            <Button variant="ghost" onClick={() => setDraft({})}>
              Discard
            </Button>
            <Button
              variant="primary"
              loading={update.isPending}
              disabled={invalid}
              onClick={() => void save()}
            >
              Save changes
            </Button>
          </>
        ) : undefined
      }
    >
      {settings.isPending ? (
        <SkeletonList label="Loading settings" rows={4} />
      ) : settings.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load these settings."
          action={
            <Button size="sm" onClick={() => void settings.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <RowGroup
          title="Limits"
          note="A lead never gets past these. CI files, database migrations and package scripts always wait for you, whatever the numbers."
        >
          <FormStack onSubmit={(e) => void save(e)} className="set-pad">
            {FIELDS.map((f) => (
              <Input
                key={f.key}
                label={
                  // Saved off the default: badged, as the "N changed" on the Advanced menu says.
                  saved(f.key, f.fallback) === String(f.fallback) ? (
                    f.label
                  ) : (
                    <>
                      {f.label}{" "}
                      <Badge variant="accent">Changed</Badge>
                    </>
                  )
                }
                hint={f.hint}
                inputMode="numeric"
                value={value(f.key, f.fallback)}
                error={errors[f.key] ?? undefined}
                onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
              />
            ))}
          </FormStack>
        </RowGroup>
      )}
      <LeaveGuard dirty={dirty} />
    </PageScaffold>
  );
}
