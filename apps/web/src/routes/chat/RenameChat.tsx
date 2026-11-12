import { Button, Dialog, Input } from "@polvo/ui";
import { useState, type FormEvent } from "react";

/** Give a chat its own name. Only for chats that are not an agent's main one. */
export function RenameChat({
  open,
  title,
  busy,
  onClose,
  onRename,
}: {
  open: boolean;
  title: string;
  busy: boolean;
  onClose: () => void;
  onRename: (title: string) => void;
}) {
  const [text, setText] = useState(title);
  const [opened, setOpened] = useState(open);
  // Every time it opens, it starts from the chat's current name.
  if (open !== opened) {
    setOpened(open);
    if (open) setText(title);
  }
  const name = text.trim();
  const error =
    name === ""
      ? "Give it a name."
      : name.length > 120
        ? "Make it a little shorter (120 letters at most)."
        : null;
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!error) onRename(name);
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Rename this chat"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={error !== null} onClick={() => submit()}>
            Rename
          </Button>
        </>
      }
    >
      <form onSubmit={submit}>
        <Input
          label="Name"
          value={text}
          autoFocus
          error={name.length > 120 ? error : undefined}
          onChange={(e) => setText(e.target.value)}
        />
      </form>
    </Dialog>
  );
}
