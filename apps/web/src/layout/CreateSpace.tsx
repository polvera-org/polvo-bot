import { Button, Card, CardBody, CardHeader, CardTitle, Dialog, Input } from "@polvo/ui";
import { useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";

import { ApiError, useCreateSpace, type Space } from "../api";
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
  const create = useCreateSpace();
  const switchSpace = useSwitchSpace();

  function submit(e: FormEvent) {
    e.preventDefault();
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
    <form id={formId} onSubmit={submit} className="stack">
      <Input
        ref={nameRef}
        label="Space name"
        placeholder="e.g. Side project"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={80}
        required
        error={create.error instanceof ApiError ? create.error.message : undefined}
      />
      {children}
    </form>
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
      description="Each space keeps its own agents, sessions, workspaces and automations."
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
      <Card>
        <CardHeader>
          <CardTitle>Create your first space</CardTitle>
        </CardHeader>
        <CardBody>
          <CreateSpaceForm
            formId="first-space-form"
            onCreated={() => undefined}
            onPendingChange={setPending}
          >
            <Button type="submit" variant="primary" loading={pending}>
              Continue
            </Button>
          </CreateSpaceForm>
        </CardBody>
      </Card>
    </div>
  );
}
