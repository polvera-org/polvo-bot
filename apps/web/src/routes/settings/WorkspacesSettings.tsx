import {
  Badge,
  Button,
  Dialog,
  IconButton,
  Input,
  ListGroup,
  ListRow,
  PageHeader,
  SegmentedControl,
  useToast,
} from "@polvo/ui";
import { FolderGit2, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

import {
  ApiError,
  useCreateWorkspace,
  useDeleteWorkspace,
  useWorkspaces,
  type Workspace,
} from "../../api";
import { QueryView } from "../../components/QueryView";

const STATUS_VARIANT = {
  ready: "success",
  cloning: "accent",
  missing: "warning",
  error: "danger",
} as const;

const sourceText = (w: Workspace) => (w.source.kind === "path" ? w.source.path : w.source.url);

/** Route `/settings/workspaces`: repos and folders agents work in. */
export function WorkspacesSettings() {
  const workspaces = useWorkspaces();
  const remove = useDeleteWorkspace();
  const [adding, setAdding] = useState(false);
  return (
    <div className="settings-page">
      <PageHeader
        title="Workspaces"
        description="Each session gets its own worktree branch in one of these."
        primaryAction={
          <Button variant="primary" leadingIcon={<Plus />} onClick={() => setAdding(true)}>
            Add workspace
          </Button>
        }
      />
      <QueryView
        query={workspaces}
        label="workspaces"
        empty={{ icon: <FolderGit2 />, title: "No workspaces yet" }}
      >
        {(list) => (
          <ListGroup sticky={false}>
            {list.map((w) => (
              <ListRow
                key={w.id}
                title={w.name}
                subtitle={`${sourceText(w)} · ${w.defaultBranch}`}
                signals={[
                  <Badge key="s" variant={STATUS_VARIANT[w.status]} dot>
                    {w.status}
                  </Badge>,
                ]}
                trailing={
                  <IconButton
                    size="sm"
                    variant="ghost"
                    icon={<Trash2 />}
                    aria-label={`Remove ${w.name}`}
                    onClick={() => remove.mutate(w.id)}
                  />
                }
              />
            ))}
          </ListGroup>
        )}
      </QueryView>
      <AddWorkspaceDialog open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}

function AddWorkspaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateWorkspace();
  const toast = useToast();
  const [kind, setKind] = useState<"path" | "clone">("path");
  const [name, setName] = useState("");
  const [where, setWhere] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate(
      {
        name: name.trim(),
        source: kind === "path" ? { kind, path: where.trim() } : { kind, url: where.trim() },
      },
      {
        onSuccess: () => {
          setName("");
          setWhere("");
          onClose();
        },
        onError: (err) =>
          toast.toast({
            title: err instanceof ApiError ? err.message : "Couldn't add the workspace.",
            variant: "danger",
          }),
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add workspace"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="add-workspace"
            variant="primary"
            loading={create.isPending}
            disabled={name.trim() === "" || where.trim() === ""}
          >
            Add
          </Button>
        </>
      }
    >
      <form id="add-workspace" className="stack" onSubmit={submit}>
        <SegmentedControl
          aria-label="Source"
          value={kind}
          onValueChange={(v) => setKind(v === "clone" ? "clone" : "path")}
          options={[
            { value: "path", label: "Local folder" },
            { value: "clone", label: "Clone a repo" },
          ]}
        />
        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
        <Input
          label={kind === "path" ? "Folder" : "Clone URL"}
          placeholder={
            kind === "path" ? "~/work/project" : "https://git.example.com/team/project.git"
          }
          value={where}
          onChange={(e) => setWhere(e.target.value)}
          required
        />
      </form>
    </Dialog>
  );
}
