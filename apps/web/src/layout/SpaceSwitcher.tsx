import { CaretUpDownIcon } from "@phosphor-icons/react/dist/csr/CaretUpDown";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
import { Avatar, Button, Icon, Menu, MenuItem, MenuSeparator } from "@polvo/ui";
import { useState } from "react";
import { useNavigate } from "react-router";

import { useActiveSpace, useSwitchSpace } from "../state/useActiveSpace";
import { NewSpaceDialog } from "./CreateSpace";
import { initialsOf } from "./initials";

/**
 * The title of the chat list: which space you are in, and the way to another one. A space is a
 * separate team of agents with its own chats; most owners have one and never open this.
 */
export function SpaceSwitcher() {
  const { space, spaces } = useActiveSpace();
  const switchSpace = useSwitchSpace();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const name = space?.name ?? "";

  return (
    <>
      <Menu
        aria-label="Spaces"
        placement="bottom-start"
        trigger={(p) => (
          <Button {...p} variant="ghost" className="space-switch on-band" title="Switch space">
            <Avatar initials={initialsOf(name)} size="sm" className="space-switch__avatar" />
            <span className="space-switch__name">
              <span className="sr-only">Space: </span>
              {name}
            </span>
            <Icon icon={CaretUpDownIcon} size={14} className="space-switch__chevron" />
          </Button>
        )}
      >
        {spaces.map((s) => {
          const current = s.id === space?.id;
          return (
            <MenuItem
              key={s.id}
              icon={current ? <Icon icon={CheckIcon} /> : <span />}
              aria-current={current || undefined}
              onSelect={() => {
                if (current) return;
                switchSpace(s.id);
                // Whatever was open belongs to the other space: start from its chat list.
                void navigate("/");
              }}
            >
              {s.name}
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem icon={<Icon icon={PlusIcon} />} onSelect={() => setCreating(true)}>
          New space…
        </MenuItem>
        <MenuItem
          icon={<Icon icon={SlidersHorizontalIcon} />}
          onSelect={() => void navigate("/settings/spaces")}
        >
          Manage spaces
        </MenuItem>
      </Menu>
      <NewSpaceDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}
