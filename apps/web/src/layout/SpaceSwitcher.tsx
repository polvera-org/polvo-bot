import { Avatar, Button, Menu, MenuItem, MenuSeparator } from "@polvo/ui";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useState } from "react";

import { useActiveSpace, useSwitchSpace } from "../state/useActiveSpace";
import { NewSpaceDialog } from "./CreateSpace";
import { initialsOf } from "./initials";

/** Brand row of the sidebar (and the phone "More" sheet): the current space and a switcher. */
export function SpaceSwitcher() {
  const { space, spaces } = useActiveSpace();
  const switchSpace = useSwitchSpace();
  const [creating, setCreating] = useState(false);
  const name = space?.name ?? "";

  return (
    <>
      <Menu
        aria-label="Spaces"
        placement="bottom-start"
        trigger={(p) => (
          <Button {...p} variant="ghost" className="space-switch" title={`Space: ${name}`}>
            <Avatar initials={initialsOf(name)} size="sm" className="space-switch__avatar" />
            <span className="space-switch__name nav-label">
              <span className="sr-only">Space: </span>
              {name}
            </span>
            <ChevronsUpDown className="space-switch__chevron nav-label" aria-hidden />
          </Button>
        )}
      >
        {spaces.map((s) => {
          const current = s.id === space?.id;
          return (
            <MenuItem
              key={s.id}
              icon={current ? <Check /> : <span />}
              aria-current={current || undefined}
              onSelect={() => {
                if (!current) switchSpace(s.id);
              }}
            >
              {s.name}
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem icon={<Plus />} onSelect={() => setCreating(true)}>
          New space…
        </MenuItem>
      </Menu>
      <NewSpaceDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}
