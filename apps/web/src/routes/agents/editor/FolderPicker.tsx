import { Badge, Button, Checkbox } from "@polvo/ui";

/**
 * The folders an agent may use, with one marked default (where each chat starts). Scratch, an empty
 * folder of each chat's own, is always there and is the default until another is chosen. Ticking
 * a folder while nothing else is ticked makes it the default; unticking the default hands that role
 * back to Scratch. Any ticked folder, Scratch included, can be made the default.
 */
export function FolderPicker({
  workspaces,
  defaultId,
  extras,
  onChange,
}: {
  workspaces: { id: string; name: string }[];
  /** "" = Scratch. */
  defaultId: string;
  extras: string[];
  onChange: (defaultId: string, extras: string[]) => void;
}) {
  const chosen = (id: string) => id === defaultId || extras.includes(id);
  const toggle = (id: string, on: boolean) => {
    if (on) {
      if (!defaultId && extras.length === 0) onChange(id, []);
      else onChange(defaultId, [...extras.filter((x) => x !== id), id]);
      return;
    }
    if (id === defaultId) onChange("", extras);
    else
      onChange(
        defaultId,
        extras.filter((x) => x !== id),
      );
  };
  // The old default stays ticked, first among the others (Scratch needs no tick).
  const makeDefault = (id: string) =>
    onChange(id, [...(defaultId ? [defaultId] : []), ...extras.filter((x) => x !== id)]);

  return (
    <div role="group" aria-label="Folders">
      <div className="agent-editor__folder">
        {/* Always there, so always ticked: the tick only keeps it lined up with the others. */}
        <Checkbox
          label="Scratch"
          hint="An empty folder of each chat's own. Always available."
          checked
          disabled
          readOnly
        />
        {!defaultId ? (
          <Badge variant="accent">Default</Badge>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Make Scratch the default"
            onClick={() => makeDefault("")}
          >
            Make default
          </Button>
        )}
      </div>
      {workspaces.length === 0 ? (
        <p className="agent-editor__muted agent-editor__pad">No folders added yet.</p>
      ) : (
        workspaces.map((w) => (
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
        ))
      )}
    </div>
  );
}
