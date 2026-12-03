import { ArchiveIcon } from "@phosphor-icons/react/dist/csr/Archive";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { UsersThreeIcon } from "@phosphor-icons/react/dist/csr/UsersThree";
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  FormStack,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  RowGroup,
  Sheet,
  useToast,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";

import {
  ApiError,
  useArchiveSpace,
  useCreateSpace,
  useRenameSpace,
  useSpaces,
  type Space,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { initialsOf } from "../../layout/initials";
import { useActiveSpace, useSwitchSpace } from "../../state/useActiveSpace";
import "./settings.css";

type Editing = { kind: "add" } | { kind: "rename"; space: Space } | null;

/**
 * Route `/settings/spaces`: the owner's spaces, one per company. Tap Switch to move into one,
 * rename or archive from the menu, add another from the bar. Archiving asks first and says what
 * happens to the agents and chats inside.
 */
export function SpacesSettings() {
  const spaces = useSpaces();
  const { space: current, spaces: all } = useActiveSpace();
  const switchSpace = useSwitchSpace();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [editing, setEditing] = useState<Editing>(null);
  const [archiving, setArchiving] = useState<Space | null>(null);
  const archive = useArchiveSpace();

  const goTo = (s: Space) => {
    switchSpace(s.id);
    void navigate("/");
  };

  return (
    <PageScaffold
      title="Spaces"
      // With one space this page sits behind Advanced; with more, its row is on the home.
      back={all.length > 1 ? "/settings" : "/settings/advanced"}
      description="A space is one company: its own agents, chats, keys and budget."
      primaryAction={{ label: "Add a space", onClick: () => setEditing({ kind: "add" }) }}
    >
      <QueryView
        query={spaces}
        label="spaces"
        empty={{
          icon: <Icon icon={UsersThreeIcon} />,
          title: "No spaces yet",
          description: "A space is one company. Add the first one.",
          action: <Button onClick={() => setEditing({ kind: "add" })}>Add a space</Button>,
        }}
      >
        {(list) => (
          <RowGroup title={list.length === 1 ? "Your space" : `Your ${list.length} spaces`}>
            {list.map((s) => {
              const isCurrent = s.id === current?.id;
              return (
                <div className="set-row" key={s.id}>
                  <span className="set-row__lead">
                    <Avatar initials={initialsOf(s.name)} size="md" />
                  </span>
                  <div className="set-row__text">
                    <span className="set-row__label">
                      {s.name}
                      {isCurrent ? <Badge variant="accent">You are here</Badge> : null}
                    </span>
                    <span className="set-row__line">
                      {isCurrent
                        ? "The one you are working in now"
                        : "Its own agents, chats and keys"}
                    </span>
                  </div>
                  <div className="set-row__end">
                    {isCurrent ? null : (
                      <Button size="sm" variant="secondary" onClick={() => goTo(s)}>
                        Switch
                      </Button>
                    )}
                    <Menu
                      aria-label={`Actions for ${s.name}`}
                      trigger={(p) => (
                        <IconButton
                          {...p}
                          variant="ghost"
                          icon={<Icon icon={DotsThreeIcon} />}
                          aria-label={`More for ${s.name}`}
                        />
                      )}
                    >
                      <MenuItem
                        icon={<Icon icon={PencilSimpleIcon} />}
                        onSelect={() => setEditing({ kind: "rename", space: s })}
                      >
                        Rename
                      </MenuItem>
                      <MenuItem
                        icon={<Icon icon={ArchiveIcon} />}
                        danger
                        disabled={isCurrent || list.length < 2}
                        onSelect={() => setArchiving(s)}
                      >
                        {isCurrent ? "Archive (switch away first)" : "Archive…"}
                      </MenuItem>
                    </Menu>
                  </div>
                </div>
              );
            })}
          </RowGroup>
        )}
      </QueryView>

      <NameSheet
        editing={editing}
        onClose={() => setEditing(null)}
        onCreated={(s) =>
          toast({
            title: `${s.name} is ready`,
            description: "It starts with no agents of its own.",
            variant: "success",
            action: { label: "Switch to it", onClick: () => goTo(s) },
          })
        }
      />

      <ConfirmDialog
        open={archiving !== null}
        onClose={() => setArchiving(null)}
        title={`Archive ${archiving?.name ?? "this space"}?`}
        description="Its agents stop working and its chats disappear from your list. Nothing is deleted: its keys, budget and history stay stored with it. Automations in it stop running."
        confirmLabel="Archive"
        loading={archive.isPending}
        onConfirm={() => {
          if (!archiving) return;
          archive.mutate(archiving.id, {
            onSuccess: () => {
              toast({ title: `${archiving.name} archived`, variant: "success" });
              setArchiving(null);
            },
            onError: (err) => {
              toast({
                title: err instanceof ApiError ? err.message : "Couldn't archive the space.",
                variant: "danger",
              });
              setArchiving(null);
            },
          });
        }}
      />
    </PageScaffold>
  );
}

function NameSheet({
  editing,
  onClose,
  onCreated,
}: {
  editing: Editing;
  onClose: () => void;
  onCreated: (s: Space) => void;
}) {
  const create = useCreateSpace();
  const rename = useRenameSpace();
  const [typed, setTyped] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const { toast } = useToast();
  const adding = editing?.kind === "add";
  const initial = editing?.kind === "rename" ? editing.space.name : "";
  const value = typed ?? initial;
  const busy = create.isPending || rename.isPending;
  const empty = value.trim() === "";

  const close = () => {
    setTyped(null);
    setTried(false);
    onClose();
  };
  const fail = (err: unknown) =>
    toast({
      title: err instanceof ApiError ? err.message : "Couldn't save that. Try again.",
      variant: "danger",
    });

  function submit(e?: FormEvent) {
    e?.preventDefault();
    setTried(true);
    if (empty || !editing) return;
    if (editing.kind === "add") {
      create.mutate(value.trim(), {
        onSuccess: (s) => {
          close();
          onCreated(s);
        },
        onError: fail,
      });
    } else {
      rename.mutate(
        { id: editing.space.id, name: value.trim() },
        { onSuccess: close, onError: fail },
      );
    }
  }

  return (
    <Sheet
      open={editing !== null}
      onClose={close}
      title={adding ? "Add a space" : "Rename space"}
      description={adding ? "Usually the name of the company." : undefined}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => submit()}>
            {adding ? "Add space" : "Save"}
          </Button>
        </>
      }
    >
      <FormStack onSubmit={submit}>
        <Input
          label="Name"
          value={value}
          maxLength={80}
          autoFocus
          error={tried && empty ? "Give the space a name." : undefined}
          onChange={(e) => setTyped(e.target.value)}
        />
      </FormStack>
    </Sheet>
  );
}
