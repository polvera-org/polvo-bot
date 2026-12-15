import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import {
  Badge,
  Banner,
  Button,
  FormStack,
  Icon,
  NavRow,
  ConfirmDialog,
  RowGroup,
  useToast,
} from "@polvo/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useNavigate, useSearchParams } from "react-router";

import {
  ApiError,
  draftAgentInstructions,
  openAgentChat,
  useAgentEditorOptions,
  useAgents,
  useCallVoices,
  useCreateAgent,
  useCredentials,
  useDeleteAgent,
  useDictationStatus,
  useHarnesses,
  useSkills,
  useUpdateAgent,
  useWorkspaces,
  type Agent,
} from "../../../api";
import { LeaveDialog } from "../../../components/LeaveGuard";
import type { MarkdownEditorHandle } from "../../../components/MarkdownEditor";
import { PageScaffold } from "../../../components/PageScaffold";
import { useGoBack } from "../../../lib/back";
import { skillTitle } from "../../../lib/skills";
import { useIsPhone } from "../../../lib/viewport";
import { useActiveSpaceId } from "../../../state/activeSpace";
import { AdvancedSection } from "./AdvancedSection";
import { ChangesSheet, MeetMoment } from "./Dialogs";
import { clearDraft, draftKey, readDraft, writeDraft } from "./draftStore";
import {
  blankForm,
  changeList,
  formFromAgent,
  sameForm,
  starterInstructions,
  toCreateInput,
  toPatch,
  validate,
  type EditorForm,
  type FormErrors,
} from "./form";
import { EngineSection } from "./EngineSection";
import { Hero } from "./Hero";
import { InstructionsSection } from "./InstructionsSection";
import { SkillsSection } from "./SkillsSection";
import { ensureTraits, syncTraits, traitLines } from "./traits";
import { TraitsSection } from "./TraitsSection";
import { VoiceSection } from "./VoiceSection";

import "./editor.css";

type Focus = "name" | "instructions" | "skills" | "advanced";

/**
 * The agent editor, for both `/agents/new` and `/agents/:id/edit`. One column: meet the agent
 * (look, name, job), its style, its voice (with the Voice calls plugin), its instructions with
 * writing help, its skills, and Advanced.
 * The form is kept as a draft on this device as the owner works.
 */
export function EditorForm({ agent }: { agent?: Agent }) {
  const editing = agent !== undefined;
  const navigate = useNavigate();
  const goBack = useGoBack(editing ? `/agents/${agent.id}` : "/agents");
  const { toast } = useToast();
  const phone = useIsPhone();
  const spaceId = useActiveSpaceId();
  const [params] = useSearchParams();
  const focus = params.get("focus") as Focus | null;

  const agents = useAgents();
  const skills = useSkills();
  const workspaces = useWorkspaces();
  const harnesses = useHarnesses();
  const credentials = useCredentials();
  const options = useAgentEditorOptions();
  const canManageDiagnostics = options.isSuccess && options.data.canManageDiagnostics === true;
  // The voice picker shows only while the Voice calls plugin can reach ElevenLabs.
  const voiceOn = useDictationStatus().data?.available === true;
  const voices = useCallVoices(voiceOn);
  const createAgent = useCreateAgent();
  const updateAgent = useUpdateAgent();
  const deleteAgent = useDeleteAgent();

  const key = draftKey(spaceId, agent?.id ?? null);
  const base = useMemo(() => (agent ? formFromAgent(agent) : blankForm()), [agent]);

  // The draft, if there is one for this same agent as it is now.
  const [start] = useState(() => {
    const d = readDraft(key, base.canReadDiagnostics, base.compactAt);
    const usable = d && (!agent || d.baseUpdatedAt === agent.updatedAt) && !sameForm(d.form, base);
    return usable
      ? { form: d.form, restored: true, skillsSeen: d.skillsSeen }
      : { form: base, restored: false, skillsSeen: null };
  });
  const [draftForm, setForm] = useState<EditorForm>(start.form);
  // Retain the draft while options load, but use the saved grant until capability is confirmed.
  const form =
    canManageDiagnostics || draftForm.canReadDiagnostics === base.canReadDiagnostics
      ? draftForm
      : { ...draftForm, canReadDiagnostics: base.canReadDiagnostics };
  const [restored, setRestored] = useState(start.restored);
  const [tried, setTried] = useState(false);
  const [serverName, setServerName] = useState<string | null>(null);
  const [helperBusy, setHelperBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<{ threadId: string | null; agentId: string } | null>(null);
  const [changesOpen, setChangesOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [advancedKey, setAdvancedKey] = useState(0);

  const nameRef = useRef<HTMLInputElement>(null);
  const jobRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<MarkdownEditorHandle>(null);
  const allowLeave = useRef(false);
  const skillsSeen = useRef<string[] | null>(start.skillsSeen);

  const patch = useCallback((p: Partial<EditorForm>) => {
    setForm((f) => ({ ...f, ...p }));
    if (p.name !== undefined) setServerName(null);
  }, []);
  const setTraits = (next: string[]) =>
    setForm((f) => ({
      ...f,
      traits: next,
      instructions: syncTraits(f.instructions, f.traits, next),
    }));

  const dirty = !sameForm(form, base);
  const draftDirty = !sameForm(draftForm, base);
  // Long instructions reach `form` once typing pauses; leaving in that pause still asks.
  const [typing, setTyping] = useState(false);

  // Keep the draft as the owner works; drop it when there is nothing left to keep.
  useEffect(() => {
    if (created) return;
    const t = setTimeout(() => {
      if (draftDirty)
        writeDraft(key, {
          form: draftForm,
          baseUpdatedAt: agent?.updatedAt ?? null,
          skillsSeen: skillsSeen.current,
        });
      else clearDraft(key);
    }, 350);
    return () => clearTimeout(t);
  }, [draftForm, draftDirty, key, agent?.updatedAt, created]);

  // Closing the tab inside the debounce must not lose the last words typed.
  const draft = { form: draftForm, dirty: draftDirty };
  const latest = useRef({ ...draft, created: false, canManageDiagnostics });
  useEffect(() => {
    latest.current = { ...draft, created: created !== null, canManageDiagnostics };
  });
  useEffect(() => {
    const onHide = () => {
      const l = latest.current;
      if (l.dirty && !l.created && !allowLeave.current)
        writeDraft(key, {
          form: l.form,
          baseUpdatedAt: agent?.updatedAt ?? null,
          skillsSeen: skillsSeen.current,
        });
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [key, agent?.updatedAt]);

  // Back from writing a new skill: attach what was made while away.
  useEffect(() => {
    const seen = skillsSeen.current;
    if (!seen || !skills.data || skills.isFetching) return;
    skillsSeen.current = null;
    const fresh = skills.data.filter((s) => !seen.includes(s.id));
    if (fresh.length === 0) return;
    setForm((f) => ({ ...f, skills: [...new Set([...f.skills, ...fresh.map((s) => s.id)])] }));
    toast({
      title: `Added ${fresh.map((s) => skillTitle(s.name)).join(", ")}`,
      description: "Your new skill is attached to this agent.",
      variant: "success",
    });
  }, [skills.data, skills.isFetching, toast]);

  // Where to start: at the top, nothing focused, so the page never opens scrolled down or with
  // the keyboard up. A new agent starts at its name (not on a phone); `?focus=` goes to a
  // section on purpose, for links that mean it ("Edit instructions", "Add skills").
  useEffect(() => {
    const where: Focus | null = focus ?? (editing ? null : "name");
    if (where === null) return;
    if (where === "name") {
      if (!phone) nameRef.current?.focus();
      return;
    }
    const id = {
      instructions: "agent-instructions",
      skills: "agent-skills",
      advanced: "agent-advanced",
    }[where];
    document.getElementById(id)?.scrollIntoView?.({ block: "start" });
    if (where === "instructions" && !phone) textRef.current?.focus({ preventScroll: true });
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const taken = (agents.data ?? []).filter((a) => a.id !== agent?.id).map((a) => a.name);
  const found = validate(form, taken, agent?.name);
  const errors: FormErrors = tried
    ? { ...found, ...(serverName ? { name: serverName } : {}) }
    : serverName
      ? { name: serverName }
      : {};

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      (dirty || typing) &&
      !allowLeave.current &&
      currentLocation.pathname !== nextLocation.pathname,
  );

  const flush = () => {
    if (draftDirty)
      writeDraft(key, {
        form: draftForm,
        baseUpdatedAt: agent?.updatedAt ?? null,
        skillsSeen: skillsSeen.current,
      });
  };

  /** Leave on purpose (to write a skill, add a folder) with the draft kept. */
  const leaveTo = (path: string) => {
    if (path.startsWith("/skills")) skillsSeen.current = (skills.data ?? []).map((s) => s.id);
    flush();
    allowLeave.current = true;
    // The skill editor offers "back to this agent" only when it was sent from here.
    void navigate(path === "/skills/new" ? "/skills/new?from=agent" : path);
  };

  const finish = (agentId: string, threadId: string | null) => {
    clearDraft(key);
    allowLeave.current = true;
    void navigate(threadId ? `/chat/${threadId}` : `/agents/${agentId}`, { replace: true });
  };

  const save = async () => {
    setTried(true);
    if (Object.keys(found).length > 0) {
      if (found.name) nameRef.current?.focus();
      else if (found.job) jobRef.current?.focus();
      else if (found.instructions) textRef.current?.focus();
      else setAdvancedKey((k) => k + 1);
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const changes = toPatch(base, form, latest.current.canManageDiagnostics);
        if (Object.keys(changes).length > 0)
          await updateAgent.mutateAsync({ id: agent.id, patch: changes });
        clearDraft(key);
        allowLeave.current = true;
        toast({ title: `Saved ${form.name.trim()}`, variant: "success" });
        void navigate(`/agents/${agent.id}`, { replace: true });
        return;
      }
      // A new agent with no instructions gets a good first version from its job.
      let instructions = form.instructions;
      if (!instructions.trim()) {
        try {
          const r = await draftAgentInstructions({
            name: form.name.trim(),
            job: form.job.trim(),
            traitLines: traitLines(form.traits),
          });
          instructions = r.instructions;
        } catch {
          instructions = starterInstructions(form.name, form.job, form.traits);
        }
        instructions = ensureTraits(instructions, form.traits);
      }
      const made = await createAgent.mutateAsync(
        toCreateInput({ ...form, instructions }, latest.current.canManageDiagnostics),
      );
      // Its main chat, for the hello (get or make: it need not exist yet).
      const threadId = made.directChat
        ? await openAgentChat(made.id).then(
            (t) => t.id,
            () => null,
          )
        : null;
      clearDraft(key);
      allowLeave.current = true;
      setCreated({ threadId, agentId: made.id });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setServerName("You already have an agent with that name. Try another.");
        nameRef.current?.focus();
      } else {
        toast({
          title: editing ? "Couldn't save your changes" : `Couldn't create ${form.name.trim()}`,
          description: "What you typed is still here.",
          variant: "danger",
          action: { label: "Try again", onClick: () => void save() },
        });
      }
    } finally {
      setSaving(false);
    }
  };

  // The hello after Create ends on its own; a tap or Enter gets there sooner.
  useEffect(() => {
    if (!created) return;
    const t = setTimeout(() => finish(created.agentId, created.threadId), 3200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [created]);

  const remove = () => {
    if (!agent) return;
    deleteAgent.mutate(agent.id, {
      onSuccess: () => {
        setConfirmDelete(false);
        clearDraft(key);
        allowLeave.current = true;
        toast({ title: `Deleted ${agent.name}` });
        void navigate("/agents", { replace: true });
      },
      onError: (err) => {
        setConfirmDelete(false);
        toast({
          title: `Couldn't delete ${agent.name}`,
          description: err instanceof Error ? err.message : "Try again in a moment.",
          variant: "danger",
        });
      },
    });
  };

  const lookups = {
    skill: (id: string) => skillTitle(skills.data?.find((s) => s.id === id)?.name) || "a skill",
    workspace: (id: string) => workspaces.data?.find((w) => w.id === id)?.name ?? "a folder",
    harness: (id: string) => harnesses.data?.find((h) => h.id === id)?.name ?? id,
    tool: (id: string) => options.data?.tools.find((t) => t.id === id)?.label ?? id,
    login: (id: string) => credentials.data?.find((c) => c.id === id)?.name ?? "a login",
    voice: (id: string) => voices.data?.items.find((v) => v.voiceId === id)?.name ?? id,
  };
  const changes = editing ? changeList(base, form, lookups) : [];

  const footer = (
    <div className="agent-editor__footer">
      <div className="agent-editor__status">
        {editing ? (
          changes.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => setChangesOpen(true)}>
              {changes.length === 1 ? "Review 1 change" : `Review ${changes.length} changes`}
            </Button>
          ) : (
            <span className="agent-editor__muted">No changes yet.</span>
          )
        ) : (
          <span className="agent-editor__muted">A name and one sentence is enough.</span>
        )}
      </div>
      <Button variant="ghost" onClick={goBack}>
        Cancel
      </Button>
      <Button
        variant="primary"
        type="submit"
        form="agent-editor-form"
        loading={saving}
        disabled={editing && !dirty}
      >
        {editing
          ? "Save changes"
          : form.name.trim()
            ? `Create ${form.name.trim()}`
            : "Create agent"}
      </Button>
    </div>
  );

  return (
    <PageScaffold
      title={editing ? `Edit ${agent.name}` : "New agent"}
      back={editing ? `/agents/${agent.id}` : "/agents"}
      description={
        editing
          ? undefined
          : "Name it and say what it is for. polvo handles the rest, and you can change anything later."
      }
      footer={footer}
    >
      <FormStack
        id="agent-editor-form"
        className="agent-editor"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {restored && dirty ? (
          <Banner
            tone="info"
            title="Picked up where you left off"
            action={
              <Button
                size="sm"
                onClick={() => {
                  clearDraft(key);
                  setForm(base);
                  setRestored(false);
                }}
              >
                Start over
              </Button>
            }
            onDismiss={() => setRestored(false)}
          >
            {editing ? "Your unsaved changes were kept." : "Your draft was kept."}
          </Banner>
        ) : null}

        {agent?.isBundled ? (
          <div className="agent-editor__origin">
            <Badge variant="accent">From the marketplace</Badge>
            <span className="agent-editor__muted">
              Added as version {agent.bundledVersion ?? "1"}.{" "}
              {agent.editedSinceInstall
                ? "You have changed it since."
                : "You haven't changed it yet."}
              {agent.updateAvailable ? " A newer version is available." : ""}
            </span>
          </div>
        ) : null}

        <EngineSection form={form} onChange={patch} />

        <Hero
          form={form}
          errors={errors}
          editing={editing}
          busy={helperBusy || saving}
          onChange={patch}
          nameRef={nameRef}
          jobRef={jobRef}
          {...(agent ? { slug: agent.slug } : {})}
        />

        <TraitsSection traits={form.traits} onChange={setTraits} />

        {voiceOn ? (
          <VoiceSection
            voices={voices}
            voiceId={form.voiceId}
            onChange={(voiceId) => patch({ voiceId })}
          />
        ) : null}

        <InstructionsSection
          form={form}
          error={errors.instructions}
          onChange={(instructions) => patch({ instructions })}
          onPending={setTyping}
          onBusy={setHelperBusy}
          textRef={textRef}
          slug={agent?.slug}
          agentId={agent?.id}
          savedInstructions={agent?.instructions}
        />

        <SkillsSection
          skills={skills}
          attached={form.skills}
          onChange={(ids) => patch({ skills: ids })}
          onNewSkill={() => leaveTo("/skills/new")}
        />

        <div id="agent-advanced">
          <AdvancedSection
            key={advancedKey}
            agentId={agent?.id}
            form={form}
            errors={errors}
            defaultOpen={focus === "advanced" || advancedKey > 0}
            canManageDiagnostics={canManageDiagnostics}
            onChange={patch}
            onLeaveTo={leaveTo}
          />
        </div>

        {editing ? (
          <RowGroup title="Remove">
            <NavRow
              tone="danger"
              icon={<Icon icon={TrashIcon} />}
              label={`Delete ${agent.name}`}
              description="Removes the agent. Its chat stays to read."
              onClick={() => setConfirmDelete(true)}
            />
          </RowGroup>
        ) : null}
      </FormStack>

      <LeaveDialog
        open={blocker.state === "blocked"}
        title={editing ? "Leave without saving?" : "Leave this agent half-made?"}
        description={
          editing
            ? `Your changes to ${agent.name} are kept as a draft on this device. They come back the next time you edit it.`
            : "It is kept as a draft on this device. It will be here when you come back to New agent."
        }
        onStay={() => blocker.reset?.()}
        onLeave={() => {
          flush();
          blocker.proceed?.();
        }}
        onDiscard={() => {
          clearDraft(key);
          allowLeave.current = true;
          blocker.proceed?.();
        }}
      />
      <ChangesSheet open={changesOpen} changes={changes} onClose={() => setChangesOpen(false)} />
      {agent ? (
        <ConfirmDialog
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          onConfirm={remove}
          loading={deleteAgent.isPending}
          title={`Delete ${agent.name}?`}
          description="You can't message it again. Its chat stays to read, marked as deleted. Skills, folders and keys it used stay where they are. This can't be undone."
          confirmLabel={`Delete ${agent.name}`}
          irreversible
        />
      ) : null}
      {created ? (
        <MeetMoment form={form} onGo={() => finish(created.agentId, created.threadId)} />
      ) : null}
    </PageScaffold>
  );
}
