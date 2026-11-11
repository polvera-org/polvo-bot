import { Badge, Button, Checkbox } from "@polvo/ui";

/**
 * The folders an agent may use, with one marked default (where each chat starts). Ticking the
 * first folder makes it the default; unticking the default hands that role to the next one.
 */
export function FolderPicker({
  workspaces,
  defaultId,
  extras,
  onChange,
}: {
  workspaces: { id: string; name: string }[];
  /** "" = none. */
  defaultId: string;
  extras: string[];
  onChange: (defaultId: string, extras: string[]) => void;
}) {
  if (workspaces.length === 0)
    return <p className="agent-editor__muted agent-editor__pad">No folders added yet.</p>;
  const chosen = (id: string) => id === defaultId || extras.includes(id);
  const toggle = (id: string, on: boolean) => {
    if (on) {
      if (!defaultId)
        onChange(
          id,
          extras.filter((x) => x !== id),
        );
      else onChange(defaultId, [...extras.filter((x) => x !== id), id]);
      return;
    }
    if (id === defaultId) onChange(extras[0] ?? "", extras.slice(1));
    else
      onChange(
        defaultId,
        extras.filter((x) => x !== id),
      );
  };
  // The old default stays ticked, first among the others.
  const makeDefault = (id: string) =>
    onChange(id, [...(defaultId ? [defaultId] : []), ...extras.filter((x) => x !== id)]);

  return (
    <div role="group" aria-label="Folders">
      {workspaces.map((w) => (
        <div key={w.id} className="agent-editor__folder">
          <Checkbox
            label={w.name}
            checked={chosen(w.id)}
            onChange={(e) => toggle(w.id, e.target.checked)}
          />
          {w.id === defaultId ? (
            <Badge variant="accent">Default</Badge>
          ) : chosen(w.id) ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Make ${w.name} the default`}
              onClick={() => makeDefault(w.id)}
            >
              Make default
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
