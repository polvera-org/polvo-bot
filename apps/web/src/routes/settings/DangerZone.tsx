import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { UserMinusIcon } from "@phosphor-icons/react/dist/csr/UserMinus";
import { WarningIcon } from "@phosphor-icons/react/dist/csr/Warning";
import { deletePhrase, matchesDeletePhrase } from "@polvo/shared";
import {
  Banner,
  Button,
  Dialog,
  FormStack,
  Icon,
  Input,
  NavRow,
  RowGroup,
  useToast,
} from "@polvo/ui";
import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";

import { ApiError, errorMessage, useDeleteAccount, useDeleteSpace, type Space } from "../../api";
import { CopyLine } from "../../components/CopyLine";
import { useActiveSpace } from "../../state/useActiveSpace";

type Kind = "space" | "account";

/** What goes, in plain words, for the list in the dialog. */
export function whatGoes(kind: Kind, space: Pick<Space, "name">, spaceCount: number): string[] {
  const inSpace = [
    "every chat and message",
    "every agent, skill and team line",
    "every automation and its history (schedules stop at once)",
    "every page, which goes offline",
    "every file polvo keeps: copied folders, uploads, agents' memory",
    "every saved key and login",
    "the budget and what was spent",
  ];
  if (kind === "space") return inSpace.map((x) => `${x[0]!.toUpperCase()}${x.slice(1)} in ${space.name}`);
  return [
    "Your account and your password: you are signed out, and polvo starts again from first-time setup",
    spaceCount === 1 ? `Your space, ${space.name}, and all that is in it` : `All ${spaceCount} of your spaces, and all that is in them`,
    ...inSpace.map((x) => `${x[0]!.toUpperCase()}${x.slice(1)}, in every space`),
  ];
}

/**
 * The confirmation for a hard delete. It says plainly what goes and that it cannot be undone,
 * then asks for the phrase `sudo delete <space name>` and the password. The delete button stays
 * off until the phrase matches exactly; the server checks both again.
 *
 * A consent surface, and the most serious one in the app: plain, inside a flame edge (flame means
 * "this cannot be undone"), with flame words and a flame confirm. No mascot, no expressions and
 * nothing playful, and nothing boxed inside it.
 */
export function DeleteDialog({
  kind,
  open,
  onClose,
  space,
  spaceCount,
}: {
  kind: Kind;
  open: boolean;
  onClose: () => void;
  space: Space;
  spaceCount: number;
}) {
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const phraseRef = useRef<HTMLInputElement>(null);
  const delSpace = useDeleteSpace();
  const delAccount = useDeleteAccount();
  const navigate = useNavigate();
  const { toast } = useToast();
  const mutation = kind === "space" ? delSpace : delAccount;
  const phrase = deletePhrase(space.name);
  const matches = matchesDeletePhrase(typed, space.name);
  const pending = mutation.isPending;

  const err = mutation.error;
  const reason =
    err instanceof ApiError && typeof err.details === "object" && err.details !== null
      ? (err.details as { reason?: unknown }).reason
      : undefined;
  const phraseError = reason === "phrase" ? errorMessage(err, "That isn't the phrase.") : undefined;
  const passwordError = reason === "password" ? errorMessage(err, "That password isn't right.") : undefined;
  const otherError = err && !phraseError && !passwordError ? errorMessage(err, "Couldn't delete. Nothing was deleted. Try again.") : undefined;

  const close = () => {
    if (pending) return;
    setTyped("");
    setPassword("");
    mutation.reset();
    onClose();
  };

  const leftoverToast = (leftovers: string[]) => {
    if (leftovers.length)
      toast({
        title: `Deleted. ${leftovers.length} folder${leftovers.length === 1 ? "" : "s"} on the server could not be removed.`,
        description: "The server's log names them; remove them by hand.",
        variant: "danger",
      });
  };

  // `mutateAsync`: the dialog may be gone (its space with it) before the answer is handled.
  async function run(): Promise<void> {
    const body = { confirm: typed, password };
    const name = space.name;
    try {
      if (kind === "space") {
        const res = await delSpace.mutateAsync({ id: space.id, ...body });
        if (res.leftovers.length) leftoverToast(res.leftovers);
        else toast({ title: `${name} was deleted.`, variant: "success" });
      } else {
        leftoverToast((await delAccount.mutateAsync({ ...body, spaceId: space.id })).leftovers);
      }
    } catch {
      return; // shown in the dialog, from the mutation's error
    }
    setTyped("");
    setPassword("");
    onClose();
    void navigate("/", { replace: true });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches || !password || pending) return;
    void run();
  }

  const formId = `delete-${kind}-form`;
  // Focus jumps to the phrase, so the dialog's description is what tells a screen reader that
  // this is permanent: both warning lines, announced on open.
  const neverId = `delete-${kind}-never`;
  const plainId = `delete-${kind}-plain`;
  const items = whatGoes(kind, space, spaceCount);
  return (
    <Dialog
      open={open}
      onClose={close}
      title={kind === "space" ? `Delete ${space.name} for good?` : "Delete your account for good?"}
      size="md"
      tone="danger"
      describedBy={`${neverId} ${plainId}`}
      className="set-danger"
      initialFocusRef={phraseRef}
      closeOnOverlayClick={false}
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={pending}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="danger"
            tone="solid"
            loading={pending}
            disabled={!matches || !password}
          >
            {kind === "space" ? "Delete this space for good" : "Delete my account for good"}
          </Button>
        </>
      }
    >
      <FormStack id={formId} onSubmit={submit}>
        <div className="set-danger__what">
          <p id={neverId} className="set-danger__never">
            <span className="set-danger__mark">
              <Icon icon={WarningIcon} weight="fill" size={16} />
            </span>
            This deletes everything, now, and it cannot be undone.
          </p>
          <p id={plainId} className="set-danger__plain">
            {kind === "space"
              ? "All of this space's data is hard deleted from this server the moment you confirm. No copy is kept and nothing can bring it back."
              : "All of your data is hard deleted from this server the moment you confirm. No copy is kept and nothing can bring it back."}
          </p>
        </div>
        <div className="set-danger__what">
          <p className="set-danger__label">What is deleted</p>
          <ul className="set-danger__list">
            {items.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
          <p className="set-lede">
            Runs in progress are stopped first. Folders of your own that agents worked in stay where they are.
            {kind === "space" && spaceCount === 1 ? " This is your only space: afterwards you'll make a new one." : ""}
          </p>
        </div>
        <div className="set-danger__what">
          <p className="set-danger__label">To confirm, type this exactly</p>
          <CopyLine text={phrase} label="The phrase to type" />
        </div>
        <Input
          ref={phraseRef}
          label="Type the phrase"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={400}
          error={phraseError}
          hint={typed && !matches ? "Not yet: it must match exactly, capitals included." : undefined}
        />
        <Input
          type="password"
          label="Your password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          maxLength={200}
          error={passwordError}
        />
        {otherError ? <Banner tone="danger" title={otherError} /> : null}
      </FormStack>
    </Dialog>
  );
}

/**
 * One hard delete, as the last row of its page under "Cannot be undone": "Delete this space…" on
 * Settings › Advanced, "Delete account…" on Settings › Your account. Both open `DeleteDialog`,
 * unchanged: the phrase and the password, checked again by the server.
 */
export function DeleteRow({ kind }: { kind: Kind }) {
  const { space, spaces } = useActiveSpace();
  const [open, setOpen] = useState(false);
  if (!space) return null;
  return (
    <>
      <RowGroup
        title="Cannot be undone"
        note="Deleting is permanent and happens at once. There is no undo, no trash and no copy kept."
      >
        {kind === "space" ? (
          <NavRow
            icon={<Icon icon={TrashIcon} />}
            tone="danger"
            label="Delete this space…"
            description={`Hard deletes ${space.name}: its chats, agents, automations, pages, files and keys.`}
            onClick={() => setOpen(true)}
          />
        ) : (
          <NavRow
            icon={<Icon icon={UserMinusIcon} />}
            tone="danger"
            label="Delete account…"
            description="Hard deletes your account and every space, with everything in them."
            onClick={() => setOpen(true)}
          />
        )}
      </RowGroup>
      <DeleteDialog
        kind={kind}
        open={open}
        onClose={() => setOpen(false)}
        space={space}
        spaceCount={spaces.length}
      />
    </>
  );
}
