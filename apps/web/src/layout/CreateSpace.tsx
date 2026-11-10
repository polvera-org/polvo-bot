import { AgentAvatar, Button, Dialog, FormStack, Input } from "@polvo/ui";
import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";

import { errorMessage, useCreateSpace, type Space } from "../api";
import { useSwitchSpace } from "../state/useActiveSpace";

function CreateSpaceForm({
  formId,
  onCreated,
  onPendingChange,
  nameRef,
  children,
}: {
  formId: string;
  onCreated: (space: Space) => void;
  onPendingChange?: (pending: boolean) => void;
  nameRef?: RefObject<HTMLInputElement | null>;
  children?: ReactNode;
}) {
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const create = useCreateSpace();
  const switchSpace = useSwitchSpace();

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (name.trim() === "") return;
    onPendingChange?.(true);
    create.mutate(name.trim(), {
      onSuccess: (space) => {
        switchSpace(space.id);
        onCreated(space);
      },
      onSettled: () => onPendingChange?.(false),
    });
  }

  return (
    <FormStack id={formId} onSubmit={submit}>
      <Input
        ref={nameRef}
        label="Space name"
        hint="A space is one company: its own agents, chats, keys and budget."
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={80}
        error={
          tried && name.trim() === ""
            ? "Give the space a name."
            : create.isError
              ? errorMessage(create.error, "Couldn't create the space. Try again.")
              : undefined
        }
      />
      {children}
    </FormStack>
  );
}

/** Dialog opened from the space switcher's "New space…". */
export function NewSpaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [pending, setPending] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New space"
      description="You can switch between spaces any time, from the name at the top of your chats."
      size="sm"
      initialFocusRef={nameRef}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="new-space-form" variant="primary" loading={pending}>
            Create space
          </Button>
        </>
      }
    >
      <CreateSpaceForm
        formId="new-space-form"
        onCreated={onClose}
        onPendingChange={setPending}
        nameRef={nameRef}
      />
    </Dialog>
  );
}

/** Shown instead of the app when the owner has no space yet. */
export function CreateFirstSpace() {
  const [pending, setPending] = useState(false);
  return (
    <div className="page-center">
      {/* Printed on the page: Polvo, the question, the one field. No card around a form. */}
      <div className="first-space">
        <AgentAvatar seed="" look="polvo" size="xl" mood="happy" />
        <h1 className="first-space__title">Create your first space</h1>
        <CreateSpaceForm
          formId="first-space-form"
          onCreated={() => undefined}
          onPendingChange={setPending}
        >
          <Button type="submit" variant="primary" loading={pending}>
            Continue
          </Button>
        </CreateSpaceForm>
      </div>
    </div>
  );
}
