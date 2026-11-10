import { ComingSoon } from "../../components/ComingSoon";

/** Route `/settings/spaces`: every space, the one you are in, rename, add. */
export function SpacesSettings() {
  return (
    <ComingSoon step="ui-settings" title="Spaces" back="/settings">
      Your spaces: switch between them, rename one, or add another for a separate team.
    </ComingSoon>
  );
}
