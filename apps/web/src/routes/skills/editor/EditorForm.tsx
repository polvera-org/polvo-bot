import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import {
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  FormStack,
  Icon,
  NavRow,
  RowGroup,
  SegmentedControl,
  useToast,
} from "@polvo/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBlocker, useNavigate, useSearchParams } from "react-router";

import {
  ApiError,
  listThreads,
  useAgents,
  useCreateSkill,
  useDeleteSkill,
  useSkills,
  useUpdateAgent,
  useUpdateSkill,
  type Skill,
} from "../../../api";
import { LeaveDialog } from "../../../components/LeaveGuard";
import { PageScaffold } from "../../../components/PageScaffold";
import { Section } from "../../../components/Section";
import { useGoBack } from "../../../lib/back";
import { skillSlug, skillTitle } from "../../../lib/skills";
import { useIsPhone } from "../../../lib/viewport";
import { useActiveSpaceId } from "../../../state/activeSpace";
import { AgentsSection } from "./AgentsSection";
import { ChangesSheet, SavedMoment } from "./Dialogs";
import { Details } from "./Details";
import { clearDraft, draftKey, findReturnTarget, readDraft, writeDraft } from "./draftStore";
import {
  blankAnswers,
  blankForm,
  changeList,
  formFromSkill,
  nameProblem,
  sameForm,
  suggestDescription,
  suggestName,
  validate,
  type SkillForm,
  type WizardAnswers,
} from "./form";
import { Helper, type Proposed } from "./Helper";
import { Preview } from "./Preview";
import type { Template } from "./templates";
import { Writing } from "./Writing";

import "./editor.css";

/**
 * The skill editor, for `/skills/new` and `/skills/:id/edit`. The writing comes first and fills
 * the screen; the name, the "use this when" line and who gets the skill come after it. The work
 * is kept as a draft on this device as the owner types.
 */
export function EditorForm({ skill }: { skill?: Skill }) {
  const editing = skill !== undefined;
  /** The saved skill's name as the owner reads it. */
  const savedTitle = skillTitle(skill?.name);
  const navigate = useNavigate();
  const goBack = useGoBack(editing ? `/skills/${skill.id}` : "/skills");
  const { toast } = useToast();
  const phone = useIsPhone();
  const spaceId = useActiveSpaceId();

  const agents = useAgents();
  const skills = useSkills();
  const createSkill = useCreateSkill();
  const updateSkill = useUpdateSkill();
  const deleteSkill = useDeleteSkill();
  const updateAgent = useUpdateAgent();

  const key = draftKey(spaceId, skill?.id ?? null);
  const savedAgents = useMemo(
    () => (skill ? (agents.data ?? []).filter((a) => a.skills.includes(skill.id)) : []),
    [agents.data, skill],
  );
  const base = useMemo(
    () =>
      skill
        ? formFromSkill(
            skill,
            savedAgents.map((a) => a.id),
          )
        : blankForm(),
    [skill, savedAgents],
  );

  const [start] = useState(() => {
    const d = readDraft(key);
    const usable = d && (!skill || d.baseUpdatedAt === skill.updatedAt) && !sameForm(d.form, base);
    return usable
      ? { form: d.form, answers: d.answers, restored: true }
      : { form: base, answers: d?.answers ?? blankAnswers(), restored: false };
  });
  const [form, setForm] = useState<SkillForm>(start.form);
  const [answers, setAnswers] = useState<WizardAnswers>(start.answers);
  const [restored, setRestored] = useState(start.restored);
  // Only when the agent editor sent the owner here (`?from=agent`): a half-made agent left on
  // this device from another visit must not claim a skill started from the Skills list.
  const [params] = useSearchParams();
  const cameFromAgent = params.get("from") === "agent";
  const [ret, setRet] = useState(() =>
    editing || !cameFromAgent ? null : findReturnTarget(spaceId),
  );
  const [view, setView] = useState<"write" | "preview">("write");
  const [tried, setTried] = useState(false);
  const [blurred, setBlurred] = useState<{ name?: boolean; description?: boolean }>({});
  const [serverName, setServerName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);
  const [given, setGiven] = useState<string[]>([]);
  const [giveOpen, setGiveOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);
  const allowLeave = useRef(false);

  const dirty = !sameForm(form, base);
  const returning = ret !== null && !editing;

  const setBody = useCallback((body: string) => {
    setForm((f) => ({ ...f, body, name: f.nameTouched ? f.name : suggestName(body) }));
    setServerName(null);
  }, []);

  // Keep the draft as the owner works; drop it when there is nothing left to keep.
  useEffect(() => {
    if (created) return;
    const t = setTimeout(() => {
      if (dirty) writeDraft(key, { form, answers, baseUpdatedAt: skill?.updatedAt ?? null });
      else clearDraft(key);
    }, 350);
    return () => clearTimeout(t);
  }, [form, answers, dirty, key, skill?.updatedAt, created]);

  // Closing the tab inside the debounce must not lose the last words typed.
  const latest = useRef({ form, answers, dirty, created: false });
  useEffect(() => {
    latest.current = { form, answers, dirty, created: created !== null };
  });
  useEffect(() => {
    const onHide = () => {
      const l = latest.current;
      if (l.dirty && !l.created && !allowLeave.current)
        writeDraft(key, {
          form: l.form,
          answers: l.answers,
          baseUpdatedAt: skill?.updatedAt ?? null,
        });
    };
    window.addEventListener("pagehide", onHide);
    return () => window.removeEventListener("pagehide", onHide);
  }, [key, skill?.updatedAt]);

  // Arrive ready to write.
  useEffect(() => {
    if (!phone) textRef.current?.focus({ preventScroll: true });
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const taken = (skills.data ?? []).filter((s) => s.id !== skill?.id).map((s) => s.name);
  const found = validate(form, taken);
  const shown = {
    body: tried ? found.body : undefined,
    name:
      serverName ??
      (tried || (blurred.name && form.name !== "") || (form.nameTouched && form.name !== "")
        ? nameProblem(form.name, taken)
        : undefined),
    description: tried || blurred.description ? found.description : undefined,
  };

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && !allowLeave.current && currentLocation.pathname !== nextLocation.pathname,
  );
  const flush = () => {
    if (dirty) writeDraft(key, { form, answers, baseUpdatedAt: skill?.updatedAt ?? null });
  };

  const agentName = (id: string) => agents.data?.find((a) => a.id === id)?.name ?? "an agent";

  /** Put an agent's skill list right: add or take away this skill, keeping its other skills. */
  const setAttached = async (skillId: string, agentId: string, on: boolean) => {
    const agent = agents.data?.find((a) => a.id === agentId);
    if (!agent) return;
    const has = agent.skills.includes(skillId);
    if (on === has) return;
    await updateAgent.mutateAsync({
      id: agentId,
      patch: {
        skills: on ? [...agent.skills, skillId] : agent.skills.filter((s) => s !== skillId),
      },
    });
  };

  const save = async () => {
    setTried(true);
    if (Object.keys(found).length > 0) {
      if (found.body) textRef.current?.focus();
      else if (found.name) nameRef.current?.focus();
      else descRef.current?.focus();
      return;
    }
    setSaving(true);
    // The owner sees and types plain words; the skill is stored under a file-style name.
    const name = form.name.trim();
    const stored = skillSlug(name);
    try {
      if (editing) {
        const patch = {
          ...(form.body !== base.body ? { body: form.body } : {}),
          ...(name !== base.name && stored !== skill.name ? { name: stored } : {}),
          ...(form.description.trim() !== base.description
            ? { description: form.description.trim() }
            : {}),
        };
        if (Object.keys(patch).length > 0) await updateSkill.mutateAsync({ id: skill.id, patch });
        for (const id of new Set([...form.agents, ...base.agents]))
          await setAttached(skill.id, id, form.agents.includes(id));
        clearDraft(key);
        allowLeave.current = true;
        toast({ title: `Saved ${name}`, variant: "success" });
        void navigate(`/skills/${skill.id}`, { replace: true });
        return;
      }
      const made = await createSkill.mutateAsync({
        name: stored,
        description: form.description.trim(),
        body: form.body,
      });
      for (const id of form.agents) await setAttached(made.id, id, true);
      clearDraft(key);
      allowLeave.current = true;
      if (ret) {
        // The agent editor attaches what appeared while the owner was away.
        toast({ title: `Saved ${name}`, variant: "success" });
        void navigate(ret.path, { replace: true });
        return;
      }
      setGiven(form.agents);
      setCreated({ id: made.id, name });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setServerName("You already have a skill with that name. Try another.");
        nameRef.current?.focus();
      } else {
        toast({
          title: editing ? "Couldn't save your changes" : `Couldn't save ${name}`,
          description: "What you wrote is still here.",
          variant: "danger",
          action: { label: "Try again", onClick: () => void save() },
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const remove = () => {
    if (!skill) return;
    deleteSkill.mutate(skill.id, {
      onSuccess: () => {
        setConfirmDelete(false);
        clearDraft(key);
        allowLeave.current = true;
        toast({ title: `Deleted ${savedTitle}` });
        void navigate("/skills", { replace: true });
      },
      onError: (err) => {
        setConfirmDelete(false);
        toast({
          title: `Couldn't delete ${savedTitle}`,
          description: err instanceof Error ? err.message : "Try again in a moment.",
          variant: "danger",
        });
      },
    });
  };

  const startFrom = (t: Template) =>
    setForm((f) => ({
      ...f,
      body: t.body,
      name: f.nameTouched ? f.name : suggestName(t.body),
      description: f.description.trim() ? f.description : t.description,
    }));

  const useProposal = (p: Proposed) => {
    const before = form;
    setForm((f) => ({
      ...f,
      body: p.body,
      name: f.nameTouched ? f.name : suggestName(p.body) || skillTitle(p.name),
      description: f.description.trim() ? f.description : p.description,
    }));
    toast({
      title: "Skill updated",
      variant: "success",
      action: { label: "Undo", onClick: () => setForm(before) },
    });
  };

  const suggest = () => {
    const next = suggestDescription(form.body);
    if (!next) return;
    const before = form.description;
    setForm((f) => ({ ...f, description: next }));
    if (before.trim())
      toast({
        title: "Replaced the line",
        action: { label: "Undo", onClick: () => setForm((f) => ({ ...f, description: before })) },
      });
  };

  const openChat = async (agentId: string) => {
    const threads = await listThreads().catch(() => []);
    const t = threads.find((x) => x.kind === "agent" && x.agentId === agentId && x.isDefault !== false);
    void navigate(t ? `/chat/${t.id}` : `/agents/${agentId}`, { replace: true });
  };

  const changes = editing ? changeList(base, form, agentName) : [];

  const footer = (
    <div className="skill-editor__footer">
      <div className="skill-editor__status">
        {editing ? (
          changes.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={() => setChangesOpen(true)}>
              {changes.length === 1 ? "Review 1 change" : `Review ${changes.length} changes`}
            </Button>
          ) : (
            <span className="skill-editor__muted">No changes yet.</span>
          )
        ) : (
          <span className="skill-editor__muted">Write first. Name it after.</span>
        )}
      </div>
      <Button variant="ghost" onClick={goBack}>
        Cancel
      </Button>
      <Button
        variant="primary"
        type="submit"
        form="skill-editor-form"
        loading={saving}
        disabled={editing && !dirty}
      >
        {editing ? "Save changes" : "Save skill"}
      </Button>
    </div>
  );

  const usedBy = savedAgents.map((a) => a.name);

  return (
    <PageScaffold
      title={editing ? `Edit ${savedTitle}` : "New skill"}
      back={editing ? `/skills/${skill.id}` : "/skills"}
      width="wide"
      description={
        editing
          ? undefined
          : "A skill is a page of instructions an agent can pick up when a task calls for it. Write it once, give it to any agent."
      }
      footer={footer}
    >
      <FormStack
        id="skill-editor-form"
        className="skill-editor"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {restored ? (
          <Banner
            tone="info"
            title="Picked up where you left off"
            action={
              <Button
                size="sm"
                onClick={() => {
                  clearDraft(key);
                  setForm(base);
                  setAnswers(blankAnswers());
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

        {returning ? (
          <Banner
            tone="info"
            title={
              ret.agentId
                ? `Saving takes you back to ${agentName(ret.agentId)}`
                : "Saving takes you back to your new agent"
            }
            action={
              <Button size="sm" onClick={() => setRet(null)}>
                Stay here instead
              </Button>
            }
          >
            It will already have this skill, and nothing you wrote there is lost.
          </Banner>
        ) : null}

        {skill?.isBundled ? (
          <div className="skill-editor__origin">
            <Badge variant="accent">From the marketplace</Badge>
            <span className="skill-editor__muted">
              Added as version {skill.bundledVersion ?? "1"}.{" "}
              {skill.editedSinceInstall || form.body !== base.body
                ? "You have changed it since."
                : "You haven't changed it yet."}
            </span>
          </div>
        ) : null}

        <div className="skill-editor__layout" data-view={view}>
          <div className="skill-editor__col skill-editor__col--write">
            <Section
              id="skill-writing"
              title="Write it here"
              description="Steps, what a good result looks like, what to avoid. A line starting with # is a heading, and - starts a list."
            >
              <div className="skill-editor__toggle">
                <SegmentedControl
                  aria-label="Show"
                  value={view}
                  onValueChange={(v) => setView(v as "write" | "preview")}
                  options={[
                    { value: "write", label: "Write" },
                    { value: "preview", label: "How it reads" },
                  ]}
                />
              </div>
              <Writing
                value={form.body}
                error={shown.body}
                textRef={textRef}
                onChange={setBody}
                onTemplate={startFrom}
                helper={
                  <Helper
                    answers={answers}
                    onAnswers={setAnswers}
                    current={form.body}
                    onUse={useProposal}
                  />
                }
              />
            </Section>

            <Details
              name={form.name}
              nameFollows={!form.nameTouched}
              description={form.description}
              errors={shown}
              canSuggest={form.body.trim() !== ""}
              nameRef={nameRef}
              descRef={descRef}
              onName={(name) => {
                setServerName(null);
                setForm((f) => ({ ...f, name, nameTouched: true }));
              }}
              onDescription={(description) => setForm((f) => ({ ...f, description }))}
              onSuggest={suggest}
              onBlur={(field) => setBlurred((b) => ({ ...b, [field]: true }))}
            />

            {!returning ? (
              <AgentsSection
                agents={agents}
                attached={form.agents}
                editing={editing}
                onChange={(ids) => setForm((f) => ({ ...f, agents: ids }))}
              />
            ) : null}

            {editing ? (
              <RowGroup title="Remove">
                <NavRow
                  tone="danger"
                  icon={<Icon icon={TrashIcon} />}
                  label={`Delete ${savedTitle}`}
                  description={
                    usedBy.length > 0
                      ? `${list(usedBy)} would lose it.`
                      : "No agent has it right now."
                  }
                  onClick={() => setConfirmDelete(true)}
                />
              </RowGroup>
            ) : null}
          </div>

          <div className="skill-editor__col skill-editor__col--preview polvo-scroll">
            <Preview name={form.name} description={form.description} body={form.body} />
          </div>
        </div>
      </FormStack>

      <LeaveDialog
        open={blocker.state === "blocked"}
        title={editing ? "Leave without saving?" : "Leave this skill half-written?"}
        description={
          editing
            ? `Your changes to ${savedTitle} are kept as a draft on this device. They come back the next time you edit it.`
            : "It is kept as a draft on this device. It will be here when you come back to New skill."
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
      {skill ? (
        <ConfirmDialog
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          onConfirm={remove}
          loading={deleteSkill.isPending}
          title={`Delete ${savedTitle}?`}
          description={
            usedBy.length > 0
              ? `${list(usedBy)} will lose it and stop following it. The agents themselves stay. This can't be undone.`
              : "No agent has it right now. This can't be undone."
          }
          confirmLabel={`Delete ${savedTitle}`}
          irreversible
        />
      ) : null}
      {created ? (
        <SavedMoment
          name={created.name}
          agents={agents.data ?? []}
          given={given}
          giveOpen={giveOpen}
          onGiveOpen={setGiveOpen}
          onToggle={(agentId, on) => {
            setGiven((g) => (on ? [...g, agentId] : g.filter((x) => x !== agentId)));
            void setAttached(created.id, agentId, on).catch(() => {
              setGiven((g) => (on ? g.filter((x) => x !== agentId) : [...g, agentId]));
              toast({
                title: "Couldn't change that",
                description: "Try again.",
                variant: "danger",
              });
            });
          }}
          onChat={() => {
            const id = given[0];
            if (id) void openChat(id);
          }}
          onDone={() => void navigate(`/skills/${created.id}`, { replace: true })}
        />
      ) : null}
    </PageScaffold>
  );
}

/** "A", "A and B", "A, B and C". */
function list(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
