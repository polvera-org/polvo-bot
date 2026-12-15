import {
  Button,
  FormField,
  FormStack,
  Input,
  SegmentedControl,
  Select,
  Sheet,
  useToast,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";

import { useGithubRepos } from "../api/github";
import { useActiveSpace } from "../state/useActiveSpace";
import { errorMessage, useCreateWorkspace, type Workspace } from "../api";
import "../routes/settings/settings.css";
import { AdvancedDisclosure } from "./Disclosure";
import { FolderBrowser } from "./FolderBrowser";

/** What the owner calls a workspace: a folder. The engineers' word stays in the code. */
export const FOLDER_SENTENCE = "A folder or code project an agent may work in.";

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

/** The name a picked folder suggests: its own, as it is on disk (the owner can change it). */
export const pickedName = (p: string) => (p.split("/").filter(Boolean).pop() ?? "").slice(0, 80);

type Mode = "empty" | "folder" | "github";

/** The clone address of a repo the GitHub token can see. */
export const githubCloneUrl = (fullName: string) => `https://github.com/${fullName}.git`;

/** The "Add a folder" sheet: used in Settings › Folders and in the Folders tab. */
export function AddFolderSheet({
  open,
  onClose,
  onAdded,
}: {
  open: boolean;
  onClose: () => void;
  onAdded?: (workspace: Workspace) => void;
}) {
  const create = useCreateWorkspace();
  const { toast } = useToast();
  // Folders on this computer are the owner's to add; a member can only copy from GitHub.
  const canUsePath = useActiveSpace().space?.role !== "member";
  const [pickedMode, setMode] = useState<Mode>("empty");
  const mode: Mode = canUsePath ? pickedMode : "github";
  const [repo, setRepo] = useState("");
  const repos = useGithubRepos(open && mode === "github");
  const [name, setName] = useState("");
  // A name the owner typed stays; one a pick filled in follows the next pick.
  const [nameTyped, setNameTyped] = useState(false);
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
    setNameTyped(false);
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
        onSuccess: (created) => {
          toast({
            title: `${finalName} added`,
            description: fromGit ? "polvo is copying it over now." : undefined,
            variant: "success",
          });
          close();
          onAdded?.(created);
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
      description={FOLDER_SENTENCE}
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
                options={
                  canUsePath
                    ? [
                        { value: "empty", label: "A new empty folder" },
                        { value: "folder", label: "A folder I have" },
                        { value: "github", label: "From GitHub" },
                      ]
                    : [{ value: "github", label: "From GitHub" }]
                }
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
              <FormField
                label="Folder"
                description={folder.trim() ? <span className="add-folder__picked">{folder.trim()}</span> : "Open the folder, then pick it."}
                error={tried && folderMissing ? "Pick a folder, or paste its path under Advanced." : undefined}
              >
                <FolderBrowser
                  picked={folder.trim()}
                  onPick={(p) => {
                    setFolder(p);
                    if (!nameTyped) setName(pickedName(p));
                  }}
                />
              </FormField>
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
          onChange={(e) => {
            setName(e.target.value);
            setNameTyped(e.target.value !== "");
          }}
        />
        <AdvancedDisclosure defaultOpen={fromGit && !fromGithub}>
          <div className="stack">
            {mode === "folder" && !fromGit ? (
              <Input
                label="Paste a path"
                hint="The folder's full path on the computer running polvo, like ~/work/website."
                placeholder="~/work/website"
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
              />
            ) : null}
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
