// The quiet part: what it is for, how much it may spend a day, what happens to a missed time,
// and, for a ready-made one, what you changed from the original.
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import type { AutomationNode, AutomationUpdatePreview } from "@polvo/shared";
import { Badge, Button, Icon, Input, NavRow, RowGroup, Sheet, Textarea } from "@polvo/ui";

import type { Automation } from "../../../api";
import type { Graph } from "./model/graph";
import type { EditorDoc } from "./model/draft";

export interface Difference {
  added: AutomationNode[];
  removed: AutomationNode[];
  changed: AutomationNode[];
  connections: boolean;
}

const sameStep = (a: AutomationNode, b: AutomationNode) =>
  a.type === b.type && a.label === b.label && JSON.stringify(a.config) === JSON.stringify(b.config);
const links = (g: Graph) =>
  g.edges
    .map((e) => `${e.source}:${e.sourcePort ?? "out"}>${e.target}`)
    .sort()
    .join("|");

/** What differs between the original a plugin shipped and the graph on screen. */
export function differences(original: Graph, now: Graph): Difference {
  const before = new Map(original.nodes.map((n) => [n.id, n]));
  const after = new Map(now.nodes.map((n) => [n.id, n]));
  return {
    added: now.nodes.filter((n) => !before.has(n.id)),
    removed: original.nodes.filter((n) => !after.has(n.id)),
    changed: now.nodes.filter((n) => before.has(n.id) && !sameStep(before.get(n.id)!, n)),
    connections: links(original) !== links(now),
  };
}
export const anyDifference = (d: Difference) =>
  d.added.length + d.removed.length + d.changed.length > 0 || d.connections;

const dollars = (micro: number | null) => (micro === null ? "" : String(micro / 1_000_000));

export function SettingsSheet({
  open,
  onClose,
  doc,
  onDoc,
  automation,
  preview,
  diff,
  onRestore,
  onTakeUpdate,
  takingUpdate,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  doc: EditorDoc;
  onDoc: (patch: Partial<EditorDoc>, key: string) => void;
  automation: Automation | null;
  preview: AutomationUpdatePreview | undefined;
  diff: Difference | null;
  onRestore: () => void;
  /** Takes the plugin's newer version (saved at once; the copy stays on or off as it was). */
  onTakeUpdate: () => void;
  takingUpdate: boolean;
  onDelete: () => void;
}) {
  const update = automation?.source?.updateAvailable ? automation.source : null;
  const cap = doc.dailyCapMicrousd;
  const capError =
    cap !== null && (!Number.isFinite(cap) || cap < 0)
      ? "Write an amount in dollars, like 2."
      : undefined;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Settings"
      description="Saved together with the steps."
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="aed-form">
        <Textarea
          label="What it is for (optional)"
          hint="A line for you and your team, shown in the list."
          autosize
          rows={2}
          value={doc.description}
          onChange={(e) => onDoc({ description: e.target.value }, "description")}
        />
        <Input
          label="Spending limit per day, in dollars (optional)"
          hint="Agents stop for the day when it is reached. Leave empty for your space's limit."
          inputMode="decimal"
          type="number"
          min={0}
          step="0.5"
          error={capError}
          value={dollars(cap)}
          onChange={(e) =>
            onDoc(
              {
                dailyCapMicrousd:
                  e.target.value === "" ? null : Math.round(Number(e.target.value) * 1_000_000),
              },
              "cap",
            )
          }
        />
        <section className="aed-note" aria-labelledby="aed-missed">
          <h3 id="aed-missed" className="aed-label">
            If a time is missed
          </h3>
          <p className="aed-muted">
            If polvo was off at the time, it still runs when it is back within 30 minutes. Later
            than that, the time is skipped and the run list says so. It never runs twice to catch
            up.
          </p>
        </section>

        {automation?.source && preview ? (
          <section className="aed-note" aria-labelledby="aed-original">
            <h3 id="aed-original" className="aed-label">
              From {automation.source.plugin === "core" ? "polvo" : automation.source.plugin},
              version {automation.source.installedVersion}
            </h3>
            {update && preview ? (
              <>
                <p>
                  <Badge variant="accent">Version {update.latestVersion} is out</Badge>
                </p>
                <ul className="aed-diff">
                  {preview.diff.added.length > 0 ? (
                    <li>
                      Adds{" "}
                      {preview.diff.added.length === 1
                        ? "a step"
                        : `${preview.diff.added.length} steps`}
                    </li>
                  ) : null}
                  {preview.diff.changed.length > 0 ? (
                    <li>
                      Changes{" "}
                      {preview.diff.changed.length === 1
                        ? "a step"
                        : `${preview.diff.changed.length} steps`}
                    </li>
                  ) : null}
                  {preview.diff.removed.length > 0 ? (
                    <li>
                      Removes{" "}
                      {preview.diff.removed.length === 1
                        ? "a step"
                        : `${preview.diff.removed.length} steps`}
                    </li>
                  ) : null}
                  {preview.diff.edgesChanged ? <li>Changes the order or the paths</li> : null}
                </ul>
                <Button variant="secondary" loading={takingUpdate} onClick={onTakeUpdate}>
                  Take version {update.latestVersion}
                </Button>
                <p className="aed-muted">
                  {update.edited
                    ? "It replaces the changes you made, and saves at once."
                    : "It saves at once. On or off stays as it is."}
                </p>
              </>
            ) : diff && anyDifference(diff) ? (
              <>
                <p>
                  <Badge variant="accent">Changed by you</Badge>
                </p>
                <ul className="aed-diff">
                  {diff.changed.map((n) => (
                    <li key={`c${n.id}`}>Changed “{n.label}”</li>
                  ))}
                  {diff.added.map((n) => (
                    <li key={`a${n.id}`}>Added “{n.label}”</li>
                  ))}
                  {diff.removed.map((n) => (
                    <li key={`r${n.id}`}>Removed “{n.label}”</li>
                  ))}
                  {diff.connections ? <li>Changed the order or the paths</li> : null}
                </ul>
                <Button variant="secondary" onClick={onRestore}>
                  Go back to the original steps
                </Button>
                <p className="aed-muted">
                  You can undo that, and nothing is saved until you press Save.
                </p>
              </>
            ) : (
              <p className="aed-muted">
                Same as the original. Change anything and it will show here.
              </p>
            )}
          </section>
        ) : null}

        {automation ? (
          <RowGroup title="Remove" headingLevel={3}>
            <NavRow
              tone="danger"
              icon={<Icon icon={TrashIcon} />}
              label={`Delete ${automation.name}`}
              description="Its past runs go with it."
              onClick={onDelete}
            />
          </RowGroup>
        ) : null}
      </div>
    </Sheet>
  );
}
