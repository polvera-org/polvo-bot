import { PasswordIcon } from "@phosphor-icons/react/dist/csr/Password";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@polvo/shared";
import { Banner, Button, FormStack, Icon, NavRow, Sheet, useToast } from "@polvo/ui";
import { useRef, useState, type FormEvent } from "react";

import { ApiError, errorMessage, useChangePassword } from "../../api";
import { PasswordField } from "../../components/PasswordField";

const WRONG_PASSWORD = "That password isn't right.";

/** The new password's hint while it is typed: the same words as setup's. */
export function newPasswordHint(password: string): string {
  if (password.length === 0) return `${MIN_PASSWORD_LENGTH} characters or more.`;
  if (password.length < MIN_PASSWORD_LENGTH) return `${MIN_PASSWORD_LENGTH - password.length} more to go.`;
  return "Long enough.";
}

/** What is missing before the form can be sent, in words that say what to do. */
export function passwordProblems(current: string, next: string): { current?: string; next?: string } {
  const e: { current?: string; next?: string } = {};
  if (current.length === 0) e.current = "Type the password you use now.";
  if (next.length === 0) e.next = "Choose a new password.";
  else if (next.length < MIN_PASSWORD_LENGTH)
    e.next = `Use at least ${MIN_PASSWORD_LENGTH} characters: ${MIN_PASSWORD_LENGTH - next.length} more to go.`;
  return e;
}

/**
 * "Change password" on Settings › Your account: a quiet row that opens a short sheet with the
 * current password and a new one. The server checks the current one and signs every other device
 * out; this one stays signed in. A wrong current password is said under its field.
 */
export function ChangePasswordRow() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <NavRow
        icon={<Icon icon={PasswordIcon} />}
        label="Change password"
        description="Your other devices are signed out when you change it."
        onClick={() => setOpen(true)}
      />
      <ChangePasswordSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function ChangePasswordSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [tried, setTried] = useState(false);
  const currentRef = useRef<HTMLInputElement>(null);
  const change = useChangePassword();
  const { toast } = useToast();
  const pending = change.isPending;

  const problems = tried ? passwordProblems(current, next) : {};
  const err = change.error;
  const wrong =
    err instanceof ApiError &&
    typeof err.details === "object" &&
    err.details !== null &&
    (err.details as { reason?: unknown }).reason === "password";
  const currentError = problems.current ?? (wrong ? errorMessage(err, WRONG_PASSWORD) : undefined);
  const otherError = err && !wrong ? errorMessage(err, "Couldn't change the password. Nothing changed. Try again.") : undefined;

  const close = () => {
    if (pending) return;
    setCurrent("");
    setNext("");
    setTried(false);
    change.reset();
    onClose();
  };

  function submit(e?: FormEvent) {
    e?.preventDefault();
    setTried(true);
    if (pending || Object.keys(passwordProblems(current, next)).length) return;
    change.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: () => {
          toast({ title: "Password changed. Other devices are signed out.", variant: "success" });
          setCurrent("");
          setNext("");
          setTried(false);
          change.reset();
          onClose();
        },
        onError: () => currentRef.current?.focus(),
      },
    );
  }

  const formId = "change-password-form";
  return (
    <Sheet
      open={open}
      onClose={close}
      title="Change password"
      description="You stay signed in here. Every other device signs in again with the new one."
      size="sm"
      initialFocusRef={currentRef}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={pending}>
            Change password
          </Button>
        </>
      }
    >
      <FormStack id={formId} onSubmit={submit}>
        <PasswordField
          ref={currentRef}
          label="Current password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => {
            setCurrent(e.target.value);
            if (err) change.reset();
          }}
          maxLength={200}
          error={currentError}
        />
        <PasswordField
          label="New password"
          autoComplete="new-password"
          hint={newPasswordHint(next)}
          value={next}
          onChange={(e) => setNext(e.target.value)}
          maxLength={MAX_PASSWORD_LENGTH}
          error={problems.next}
        />
        {otherError ? <Banner tone="danger" title={otherError} /> : null}
      </FormStack>
    </Sheet>
  );
}
