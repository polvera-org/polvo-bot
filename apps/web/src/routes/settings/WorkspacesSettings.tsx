import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { GitBranchIcon } from "@phosphor-icons/react/dist/csr/GitBranch";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { WarningIcon } from "@phosphor-icons/react/dist/csr/Warning";
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  RowGroup,
  SegmentedControl,
  Select,
  Sheet,
  Switch,
  FormField,
  FormStack,
  useToast,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";

import { useGithubRepos } from "../../api/github";

import {
  branchRefusalOf,
  errorMessage,
  useAgents,
  useCheckWorkspace,
  useCreateWorkspace,
  useDeleteWorkspace,
  useUpdateWorkspace,
  useWorkspaces,
  type Agent,
  type Workspace,
} from "../../api";
import { AdvancedDisclosure } from "../../components/Disclosure";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import "./settings.css";

/** What the owner calls a workspace: a folder. The engineers' word stays in the code. */
const SENTENCE = "A folder or code project an agent may work in.";

/** Where the workspace comes from, in words an owner would use. */
export function whereFrom(w: Workspace): string {
  if (w.source.kind === "path") return `A folder on this computer: ${w.source.path}`;
  const from = `Copied from ${w.source.url.replace(/^https?:\/\//, "").replace(/\.git$/, "")}`;
  return w.signedIn ? `${from} · uses your GitHub connection` : from;
}

/** Who works in it: the agents whose starting folder it is. */
export function usedBy(w: Workspace, agents: Agent[]): string {
  const names = agents.filter((a) => a.defaultWorkspaceId === w.id).map((a) => a.name);
  if (names.length === 0) return "No agent starts here yet";
  if (names.length === 1) return `Used by ${names[0]}`;
  return `Used by ${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Why a folder's last prepare failed, as the server put it; a row from before that knew less. */
export function troubleWords(w: Workspace): string {
  if (!w.problem) return "polvo couldn't open it last time. Check it again.";
  return w.problem.fix ? `${w.problem.message} ${w.problem.fix}` : w.problem.message;
}

type CheckState =
  { state: "checking" } | { state: "ok" } | { state: "bad"; message: string; fix: string | null };

/**
 * Route `/settings/workspaces`: says what a workspace is, lists them with where they come from
 * and who uses them, checks that polvo can reach each, adds and removes. Git words live only
 * under "Advanced": in the add sheet, and one per folder for its target branch, its checks and
 * pull requests without asking.
 */
export function WorkspacesSettings() {
  const workspaces = useWorkspaces();
  const agents = useAgents();
  const check = useCheckWorkspace();
  const remove = useDeleteWorkspace();
  const { toast } = useToast();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Workspace | null>(null);
  const [editingCheck, setEditingCheck] = useState<Workspace | null>(null);
  const [editingBranch, setEditingBranch] = useState<Workspace | null>(null);
  const [checks, setChecks] = useState<Record<string, CheckState>>({});

  const runCheck = (w: Workspace) => {
    setChecks((c) => ({ ...c, [w.id]: { state: "checking" } }));
    check.mutate(w.id, {
      onSuccess: (r) =>
        setChecks((c) => ({
          ...c,
          [w.id]: r.ok
            ? { state: "ok" }
            : { state: "bad", message: r.message ?? "polvo can't open it.", fix: r.fix },
        })),
      onError: () => {
        setChecks((c) => {
          const { [w.id]: _gone, ...rest } = c;
          return rest;
        });
        toast({ title: "Couldn't check that. Try again.", variant: "danger" });
      },
    });
  };

  const using = removing
    ? (agents.data ?? []).filter((a) => a.defaultWorkspaceId === removing.id)
    : [];

  return (
    <PageScaffold
      title="Folders"
      back="/settings"
      description={`${SENTENCE} Each conversation works on its own copy, so nothing changes until you say so.`}
      primaryAction={{ label: "Add a folder", onClick: () => setAdding(true) }}
    >
      <QueryView
        query={workspaces}
        label="folders"
        empty={{
          icon: <Icon icon={FolderIcon} />,
          title: "No folders yet",
          description: `${SENTENCE} Add one so an agent can read and change real files.`,
          action: <Button onClick={() => setAdding(true)}>Add a folder</Button>,
        }}
      >
        {(list) => (
          <RowGroup title={list.length === 1 ? "1 folder" : `${list.length} folders`}>
            {list.map((w) => {
              const c = checks[w.id];
              const cloning = w.status === "cloning";
              const trouble = w.status === "missing" || w.status === "error";
              return (
                <div className="set-folder" key={w.id}>
                  <div className="set-row">
                    <span className="set-row__lead">
                      <span className="set-tile">
                        <Icon icon={FolderIcon} size={22} />
                      </span>
                    </span>
                    <div className="set-row__text">
                      <span className="set-row__label">
                        {w.name}
                        {cloning ? <Badge variant="accent">Copying…</Badge> : null}
                      </span>
                      <span className="set-row__line">{whereFrom(w)}</span>
                      <span className="set-row__line">{usedBy(w, agents.data ?? [])}</span>
                      {w.openPrsUnasked ? (
                        // Under Advanced, but never on and out of sight.
                        <span className="set-row__line set-row__line--risk">
                          <Icon icon={WarningIcon} size={14} /> Opens pull requests without asking
                        </span>
                      ) : null}
                      <span
                        className={`set-row__line ${c?.state === "bad" || (!c && trouble) ? "set-row__line--bad" : ""}`}
                        role="status"
                      >
                        {c?.state === "checking" ? "Checking…" : null}
                        {c?.state === "ok" ? "polvo can reach it" : null}
                        {c?.state === "bad"
                          ? `polvo can't reach it: ${c.message}${c.fix ? ` ${c.fix}` : ""}`
                          : null}
                        {!c && trouble ? troubleWords(w) : null}
                      </span>
                    </div>
                    <div className="set-row__end">
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={c?.state === "checking"}
                        onClick={() => runCheck(w)}
                        aria-label={`Check ${w.name}`}
                      >
                        Check
                      </Button>
                      <Menu
                        aria-label={`Actions for ${w.name}`}
                        trigger={(p) => (
                          <IconButton
                            {...p}
                            variant="ghost"
                            icon={<Icon icon={DotsThreeIcon} />}
                            aria-label={`More for ${w.name}`}
                          />
                        )}
                      >
                        <MenuItem
                          icon={<Icon icon={GitBranchIcon} />}
                          onSelect={() => setEditingBranch(w)}
                        >
                          Target branch…
                        </MenuItem>
                        <MenuItem
                          icon={<Icon icon={ListChecksIcon} />}
                          onSelect={() => setEditingCheck(w)}
                        >
                          Check command…
                        </MenuItem>
                        <MenuItem
                          icon={<Icon icon={TrashIcon} />}
                          danger
                          onSelect={() => setRemoving(w)}
                        >
                          Remove…
                        </MenuItem>
                      </Menu>
                    </div>
                  </div>
                  <div className="set-folder__body">
                    <AdvancedDisclosure changed={folderChanged(w)}>
                      <div className="set-folder__advanced">
                        <div className="set-folder__item">
                          <span className="set-row__line" data-testid="target-branch">
                            {targetBranchWords(w)}
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Change the target branch of ${w.name}`}
                            onClick={() => setEditingBranch(w)}
                          >
                            Change…
                          </Button>
                        </div>
                        <div className="set-folder__item">
                          <span className="set-row__line" data-testid="check-command">
                            {checkCommandWords(w)}
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Change the checks of ${w.name}`}
                            onClick={() => setEditingCheck(w)}
                          >
                            Change…
                          </Button>
                        </div>
                        <PrsUnasked workspace={w} />
                      </div>
                    </AdvancedDisclosure>
                  </div>
                </div>
              );
            })}
          </RowGroup>
        )}
      </QueryView>

      <AddWorkspaceSheet open={adding} onClose={() => setAdding(false)} />

      <CheckCommandDialog workspace={editingCheck} onClose={() => setEditingCheck(null)} />

      <TargetBranchDialog workspace={editingBranch} onClose={() => setEditingBranch(null)} />

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? "this folder"}?`}
        description={
          using.length > 0
            ? `${using.map((a) => a.name).join(", ")} will start in an empty folder of their own instead. Your files are not deleted.`
            : "No agent starts in it. Your files are not deleted."
        }
        confirmLabel="Remove"
        loading={remove.isPending}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(removing.id, {
            onSuccess: () => {
              toast({ title: `${removing.name} removed`, variant: "success" });
              setRemoving(null);
            },
            onError: () => {
              toast({ title: "Couldn't remove it. Try again.", variant: "danger" });
              setRemoving(null);
            },
          });
        }}
      />
    </PageScaffold>
  );
}

/**
 * How many of a folder's Advanced settings differ from a new folder's: checks before merging, and
 * pull requests without asking. The target branch has no default the client knows: not counted.
 */
export const folderChanged = (
  w: Pick<Workspace, "checkCommand" | "openPrsUnasked">,
): number => (w.checkCommand ? 1 : 0) + (w.openPrsUnasked ? 1 : 0);

/** The words of the folder's "Open pull requests without asking" switch, pinned in tests. */
export const PRS_UNASKED_LABEL = "Open pull requests without asking";
export const PRS_UNASKED_HELP =
  "When an agent that works without asking, or you, open a pull request from this folder, it goes out with no approval card: polvo pushes the branch and opens the pull request. You review it on GitHub or in the review queue. polvo never merges it.";

/**
 * "Open pull requests without asking" for one folder. Off by default; only the space's owner may
 * change it (the server says so to anyone else), and the change is audited. Switching it on
 * removes an approval, so it asks first; switching it off never asks.
 */
function PrsUnasked({ workspace: w }: { workspace: Workspace }) {
  const update = useUpdateWorkspace();
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  const save = (on: boolean) =>
    update.mutate(
      { id: w.id, patch: { openPrsUnasked: on } },
      {
        onSettled: () => setAsking(false),
        onError: (err) =>
          toast({
            title: errorMessage(err, "Couldn't change that. Try again."),
            variant: "danger",
          }),
      },
    );
  return (
    <>
      <PrsUnaskedSwitch
        workspace={w}
        disabled={update.isPending}
        onChange={(on) => (on ? setAsking(true) : save(false))}
      />
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        title={`Open pull requests from ${w.name} without asking?`}
        description="Each pull request from this folder goes out with no approval card. You still review it on GitHub or in the review queue, and polvo never merges it."
        confirmLabel="Turn it on"
        tone="primary"
        loading={update.isPending}
        onConfirm={() => save(true)}
      />
    </>
  );
}

function PrsUnaskedSwitch({
  workspace: w,
  disabled,
  onChange,
}: {
  workspace: Workspace;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Switch
      label={
        <>
          {PRS_UNASKED_LABEL}
          <span className="polvo-sr-only"> for {w.name}</span>
        </>
      }
      description={PRS_UNASKED_HELP}
      checked={w.openPrsUnasked ?? false}
      disabled={disabled}
      onCheckedChange={onChange}
    />
  );
}

/** The folder's check, in one line: what a child must pass before its work is merged. */
export function checkCommandWords(w: Workspace): string {
  return w.checkCommand
    ? `Checks before merging: ${w.checkCommand}`
    : "No checks before merging";
}

/**
 * The command a child runs in its own copy before a lead merges its work. Empty means none.
 * It runs with the folder's own tools, so it is typed exactly as in a terminal.
 */
function CheckCommandDialog({
  workspace,
  onClose,
}: {
  workspace: Workspace | null;
  onClose: () => void;
}) {
  const update = useUpdateWorkspace();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [shownFor, setShownFor] = useState<string | null>(null);
  // Every time it opens, it starts from the folder's saved command.
  if ((workspace?.id ?? null) !== shownFor) {
    setShownFor(workspace?.id ?? null);
    if (workspace) setText(workspace.checkCommand ?? "");
  }
  const tooLong = text.trim().length > 500;
  const save = (e?: FormEvent) => {
    e?.preventDefault();
    if (!workspace || tooLong) return;
    update.mutate(
      { id: workspace.id, patch: { checkCommand: text.trim() || null } },
      {
        onSuccess: () => {
          toast({ title: "Saved", variant: "success" });
          onClose();
        },
        onError: (err) =>
          toast({ title: errorMessage(err, "Couldn't save that. Try again."), variant: "danger" }),
      },
    );
  };
  return (
    <Dialog
      open={workspace !== null}
      onClose={onClose}
      title={`Checks for ${workspace?.name ?? "this folder"}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={update.isPending} disabled={tooLong} onClick={() => save()}>
            Save
          </Button>
        </>
      }
    >
      <form onSubmit={save}>
        <Input
          label="Check command"
          hint="Runs in a helper's copy before its work is merged, for example pnpm turbo run typecheck test. Leave it empty for no checks."
          placeholder="pnpm turbo run typecheck test"
          value={text}
          autoFocus
          spellCheck={false}
          error={tooLong ? "At most 500 characters." : undefined}
          onChange={(e) => setText(e.target.value)}
        />
      </form>
    </Dialog>
  );
}

/** The folder's branch, in one line: where new work starts and where pull requests go. */
export function targetBranchWords(w: Workspace): string {
  return `Work starts from ${w.defaultBranch}, and pull requests go into it`;
}

/** What git refuses in a branch name, near enough to catch a slip before the server does. */
const BAD_BRANCH = /[\s~^:?*[\\]|\.\.|^[-/.]|[/.]$|@\{/;

/**
 * The branch new conversations start from and pull requests go into ("dev" where "main" only
 * takes tested work). Pull requests already open keep the branch they were opened against.
 */
function TargetBranchDialog({
  workspace,
  onClose,
}: {
  workspace: Workspace | null;
  onClose: () => void;
}) {
  const update = useUpdateWorkspace();
  const { toast } = useToast();
  const [text, setText] = useState("");
  // The server's refusal of a branch the folder's remote does not have, until the name changes.
  const [refused, setRefused] = useState<string | null>(null);
  const [shownFor, setShownFor] = useState<string | null>(null);
  // Every time it opens, it starts from the folder's saved branch.
  if ((workspace?.id ?? null) !== shownFor) {
    setShownFor(workspace?.id ?? null);
    setRefused(null);
    if (workspace) setText(workspace.defaultBranch);
  }
  const name = text.trim();
  const error =
    name.length > 200
      ? "At most 200 characters."
      : name && BAD_BRANCH.test(name)
        ? "That is not a branch name."
        : undefined;
  const blocked = !name || error !== undefined;
  const save = (e?: FormEvent) => {
    e?.preventDefault();
    if (!workspace || blocked) return;
    if (name === workspace.defaultBranch) return onClose();
    update.mutate(
      { id: workspace.id, patch: { defaultBranch: name } },
      {
        // A branch polvo could not check (the remote could not be read) is saved with a warning.
        onSuccess: (saved) => {
          toast(
            saved.warning
              ? { title: saved.warning, variant: "warning" }
              : { title: "Saved", variant: "success" },
          );
          onClose();
        },
        onError: (err) => {
          const refusal = branchRefusalOf(err);
          if (refusal) return setRefused(refusal);
          toast({ title: errorMessage(err, "Couldn't save that. Try again."), variant: "danger" });
        },
      },
    );
  };
  return (
    <Dialog
      open={workspace !== null}
      onClose={onClose}
      title={`Target branch for ${workspace?.name ?? "this folder"}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={update.isPending} disabled={blocked} onClick={() => save()}>
            Save
          </Button>
        </>
      }
    >
      <form onSubmit={save}>
        <Input
          label="Target branch"
          hint="New conversations start from this branch and pull requests go into it. It must exist on the folder's remote already. Pull requests that are open keep their branch."
          placeholder="dev"
          value={text}
          autoFocus
          spellCheck={false}
          error={error ?? refused ?? undefined}
          onChange={(e) => {
            setText(e.target.value);
            setRefused(null);
          }}
        />
      </form>
    </Dialog>
  );
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** A name worth offering, from the last part of a folder or git address. */
export function suggestName(where: string): string {
  const tail =
    where
      .trim()
      .replace(/\/+$/, "")
      .replace(/\.git$/, "")
      .split("/")
      .pop() ?? "";
  return slug(tail);
}

type Mode = "empty" | "folder" | "github";

/** The clone address of a repo the GitHub token can see. */
export const githubCloneUrl = (fullName: string) => `https://github.com/${fullName}.git`;

function AddWorkspaceSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateWorkspace();
  const { toast } = useToast();
  const [mode, setMode] = useState<Mode>("empty");
  const [repo, setRepo] = useState("");
  const repos = useGithubRepos(open && mode === "github");
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [url, setUrl] = useState("");
  const [branch, setBranch] = useState("main");
  const [tried, setTried] = useState(false);

  const fromGithub = mode === "github";
  const fromGit = fromGithub || url.trim() !== "";
  const cloneUrl = fromGithub ? (repo ? githubCloneUrl(repo) : "") : url.trim();
  const suggested = fromGit ? suggestName(cloneUrl) : mode === "folder" ? suggestName(folder) : "";
  const finalName = name.trim() || suggested;
  const folderMissing = !fromGit && mode === "folder" && folder.trim() === "";
  const repoMissing = fromGithub && repo === "";
  const nameMissing = finalName === "";

  const close = () => {
    setName("");
    setFolder("");
    setUrl("");
    setBranch("main");
    setMode("empty");
    setRepo("");
    setTried(false);
    onClose();
  };

  function submit(e?: FormEvent) {
    e?.preventDefault();
    setTried(true);
    if (folderMissing || nameMissing || repoMissing) return;
    const source = fromGit
      ? ({ kind: "clone", url: cloneUrl } as const)
      : mode === "folder"
        ? ({ kind: "path", path: folder.trim() } as const)
        : ({ kind: "path", path: `~/polvo-workspaces/${slug(finalName) || "workspace"}` } as const);
    create.mutate(
      { name: finalName, source, defaultBranch: branch.trim() || "main" },
      {
        onSuccess: () => {
          toast({
            title: `${finalName} added`,
            description: fromGit ? "polvo is copying it over now." : undefined,
            variant: "success",
          });
          close();
        },
        onError: (err) =>
          toast({
            title: errorMessage(err, "Couldn't add the folder. Try again."),
            variant: "danger",
          }),
      },
    );
  }

  return (
    <Sheet
      open={open}
      onClose={close}
      title="Add a folder"
      description={SENTENCE}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} onClick={() => submit()}>
            Add folder
          </Button>
        </>
      }
    >
      <FormStack onSubmit={submit}>
        {fromGit && !fromGithub ? null : (
          <>
            <FormField label="Where does the work live?">
              <SegmentedControl
                aria-label="Where does the work live?"
                value={mode}
                onValueChange={(v) => setMode(v === "folder" || v === "github" ? v : "empty")}
                options={[
                  { value: "empty", label: "A new empty folder" },
                  { value: "folder", label: "A folder I have" },
                  { value: "github", label: "From GitHub" },
                ]}
              />
            </FormField>
            {mode === "github" ? (
              repos.isError ? (
                <p className="set-lede">
                  Connect GitHub first: polvo uses that connection to copy the repository, keep it
                  up to date and send your changes. <Link to="/settings/github">Open GitHub settings</Link>
                </p>
              ) : (
                <Select
                  label="Repository"
                  hint="polvo copies it, keeps it up to date and sends changes with your GitHub connection."
                  placeholder={repos.isPending ? "Loading your repositories…" : "Pick a repository"}
                  disabled={repos.isPending}
                  value={repo}
                  error={tried && repoMissing ? "Pick a repository." : undefined}
                  options={(repos.data?.items ?? [])
                    .filter((r) => !r.archived)
                    .map((r) => ({ value: r.fullName, label: r.private ? `${r.fullName} · private` : r.fullName }))}
                  onChange={(v) => {
                    setRepo(v);
                    const found = repos.data?.items.find((r) => r.fullName === v);
                    if (found) setBranch(found.defaultBranch);
                  }}
                />
              )
            ) : mode === "folder" ? (
              <Input
                label="Folder"
                hint="Where it is on this computer, like ~/work/website."
                placeholder="~/work/website"
                value={folder}
                error={tried && folderMissing ? "Say which folder." : undefined}
                onChange={(e) => setFolder(e.target.value)}
              />
            ) : (
              <p className="set-lede">
                polvo makes the folder for you. Agents can fill it from nothing.
              </p>
            )}
          </>
        )}
        <Input
          label="Name"
          hint="What you will call it. You can change it later."
          placeholder={suggested || "Website"}
          value={name}
          error={tried && nameMissing ? "Give it a name." : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        <AdvancedDisclosure defaultOpen={fromGit && !fromGithub}>
          <div className="stack">
            {fromGithub ? null : (
            <Input
              label="Copy from a git address"
              hint="If the project lives on GitHub or similar, paste its git address and polvo copies it. Leave empty otherwise."
              placeholder="https://github.com/your-team/website.git"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            )}
            <Input
              label="Branch to start from"
              hint="Almost always “main”."
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            />
          </div>
        </AdvancedDisclosure>
      </FormStack>
    </Sheet>
  );
}
