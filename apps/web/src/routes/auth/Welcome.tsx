import {
  AgentAvatar,
  Badge,
  Banner,
  Button,
  FormStack,
  Input,
  NavRow,
  RowGroup,
  SkeletonList,
  SuggestionChip,
  Textarea,
  useToast,
  type PolveraCue,
  type PolveraReaction,
} from "@polvo/ui";
import { Building2, Cpu, Shuffle, UserRound, UsersRound } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";

import {
  ApiError,
  errorMessage,
  useCompleteSetup,
  useEnterApp,
  useRecheckHarnesses,
  useSetupStatus,
  type HarnessCheck,
  type SetupStatus,
} from "../../api";
import { AuthFrame, Host } from "./AuthFrame";
import { CheckList, ChoiceList, FacePicker } from "./ChoiceList";
import {
  PERSONALITIES,
  chosenTeam,
  initialFaces,
  leadMessage,
  listNames,
  nextName,
  personalityById,
  shuffledFaces,
} from "./lead";
import { PasswordField } from "./PasswordField";
import {
  MIN_PASSWORD,
  clearDraft,
  emptyAnswers,
  firstName,
  problems,
  readDraft,
  readyHarnesses,
  resolveStep,
  spaceSuggestions,
  stepsFor,
  writeDraft,
  type Answers,
  type FieldErrors,
  type StepId,
} from "./steps";

/** A face for the main agent before the template gives one. */
const FALLBACK_SEED = "polvo-welcome";

/**
 * Route `/welcome`: the first run on a fresh install. One question per step, from nothing to the
 * first agent's chat, hosted by polvera. The step is in the address (`?step=space`), so Back, the
 * browser's back and a reload all land on a step; answers live in this tab (never the password).
 * See DESIGN.md.
 */
export function Welcome() {
  const status = useSetupStatus();
  if (status.data) return <WelcomeFlow status={status.data} />;
  return (
    <AuthFrame tabTitle="Set up polvo">
      {status.isError ? (
        <Banner
          tone="danger"
          title="Can't reach polvo."
          action={
            <Button size="sm" onClick={() => void status.refetch()}>
              Try again
            </Button>
          }
        >
          The server didn't answer. Check that it is running.
        </Banner>
      ) : (
        <SkeletonList rows={3} />
      )}
    </AuthFrame>
  );
}

type Failure =
  | { kind: "taken" }
  | { kind: "rejected"; message: string }
  | { kind: "refused"; message: string }
  | { kind: "offline" };

function WelcomeFlow({ status }: { status: SetupStatus }) {
  const navigate = useNavigate();
  const enterApp = useEnterApp();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();

  // Answers start from this tab's draft. The password never left memory, so a reload asks again.
  const [draft] = useState(() => readDraft());
  const [answers, setAnswers] = useState<Answers>(() => {
    const a: Answers = { ...emptyAnswers(), ...draft };
    // The main agent starts with the template's name: the short path is Continue.
    if (status.lead && a.leadName.trim() === "") a.leadName = status.lead.name;
    return a;
  });
  const [furthest, setFurthest] = useState<StepId | null>(draft?.furthest ?? null);
  const steps = useMemo(() => stepsFor(status), [status]);
  const [resumed, setResumed] = useState(
    () => draft?.furthest != null && steps.indexOf(draft.furthest) > steps.indexOf("you"),
  );

  const step = resolveStep(steps, params.get("step"), answers);
  const index = steps.indexOf(step);
  // Which way the last move went: the words slide in from that side.
  const [dir, setDir] = useState<"forward" | "back">("forward");

  // Keep the address on the step actually shown (a deep link past an open step lands earlier).
  useEffect(() => {
    if (params.get("step") !== step && !(step === "hello" && !params.get("step")))
      setParams({ step }, { replace: true });
  }, [params, setParams, step]);

  useEffect(() => writeDraft(answers, furthest), [answers, furthest]);

  const [shownErrors, setShownErrors] = useState<Set<StepId>>(new Set());
  const [codeError, setCodeError] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  // The main agent may not share a ready-made agent's name: a hand-off finds teammates by name.
  const taken = useMemo(() => status.starters.map((s) => s.name), [status.starters]);
  const errors: FieldErrors = shownErrors.has(step) ? problems(step, answers, { taken }) : {};

  const set = <K extends keyof Answers>(key: K, value: Answers[K]) => {
    setAnswers((a) => ({ ...a, [key]: value }));
    if (key === "setupCode") setCodeError(null);
  };

  function go(to: StepId) {
    setDir(steps.indexOf(to) >= index ? "forward" : "back");
    setFurthest((f) => (f && steps.indexOf(f) > steps.indexOf(to) ? f : to));
    void setParams(to === "hello" ? {} : { step: to });
  }

  /** Continue: show what is missing, or move on (back to where a reload interrupted you). */
  function next() {
    const missing = problems(step, answers, { taken });
    if (Object.keys(missing).length > 0) {
      setShownErrors((s) => new Set(s).add(step));
      focusFirstInvalid();
      return;
    }
    if (step === "you" && resumed && furthest && steps.indexOf(furthest) > index) {
      setResumed(false);
      go(furthest);
      return;
    }
    const after = steps[index + 1];
    if (after) go(after);
  }

  function back() {
    const before = steps[index - 1];
    if (before) go(before);
  }

  // Focus: the first field of a step that asks something, otherwise the question itself.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const field = bodyRef.current?.querySelector<HTMLElement>(
      "input:not([type=radio]):not([type=checkbox]), textarea",
    );
    const target = field && step !== "ready" ? field : titleRef.current;
    // On the very first paint of the hello step leave focus where the browser put it.
    if (first.current && step === "hello") {
      first.current = false;
      return;
    }
    first.current = false;
    target?.focus({ preventScroll: false });
  }, [step]);

  function focusFirstInvalid() {
    requestAnimationFrame(() =>
      bodyRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(),
    );
  }

  /* ---- finishing ---- */

  const complete = useCompleteSetup();
  const recheck = useRecheckHarnesses();
  const lead = status.lead;
  const leadName = answers.leadName.trim();
  const leadSeed = answers.leadSeed ?? lead?.avatarSeed ?? FALLBACK_SEED;
  const personality = personalityById(answers.personality);
  const team = chosenTeam(status.starters, answers.team);
  const [faces, setFaces] = useState(() =>
    initialFaces(lead?.avatarSeed ?? FALLBACK_SEED, answers.leadSeed),
  );
  // Who the app opens on, and who the first message goes to: the main agent, or (on a catalog
  // without one) the first agent picked.
  const target = lead
    ? { name: leadName, seed: leadSeed, firstMessage: leadMessage(lead.firstMessage, leadName) }
    : team[0]
      ? { name: team[0].name, seed: team[0].avatarSeed, firstMessage: team[0].firstMessage }
      : null;
  const canThink = readyHarnesses(status).length > 0;
  const message = answers.message ?? target?.firstMessage ?? "";

  function finish(send: boolean) {
    if (complete.isPending || complete.isSuccess) return;
    setFailure(null);
    complete.mutate(
      {
        setup: {
          name: answers.name.trim(),
          email: answers.email.trim(),
          password: answers.password,
          spaceName: answers.spaceName.trim(),
          ...(lead
            ? { lead: { name: leadName, avatarSeed: leadSeed, traits: personality.traits } }
            : {}),
          ...(status.starters.length > 0 ? { team: team.map((s) => s.id) } : {}),
          ...(status.tokenRequired ? { setupToken: answers.setupCode.trim() } : {}),
        },
        ...(send && target && canThink ? { firstMessage: message } : {}),
      },
      {
        onSuccess: (r) => {
          clearDraft();
          enterApp();
          void navigate(r.threadId ? `/chat/${r.threadId}` : "/", { replace: true });
          if (r.sent === false)
            toast({
              title: "Your first message didn't go out.",
              description: "Everything else is set up. Send it again from the chat.",
              variant: "danger",
            });
        },
        onError: (err) => {
          // A 403 means "wrong setup code" only when this install asks for one. Otherwise it is
          // the server refusing the request (opened at another address, say): show its reason.
          if (
            err instanceof ApiError &&
            err.status === 403 &&
            err.code === "forbidden" &&
            status.tokenRequired
          ) {
            setCodeError("That code doesn't match. Copy it again from the .env file.");
            setShownErrors((s) => new Set(s).add("code"));
            go("code");
          } else if (err instanceof ApiError && err.status === 409) setFailure({ kind: "taken" });
          else if (err instanceof ApiError && err.status === 400)
            setFailure({ kind: "rejected", message: err.message });
          else if (err instanceof ApiError && err.code !== "network_error")
            setFailure({ kind: "refused", message: errorMessage(err, "Try again in a moment.") });
          else setFailure({ kind: "offline" });
        },
      },
    );
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (step === "ready") finish(Boolean(target && canThink));
    else if (step === "check" && !canThink) recheck.mutate();
    else next();
  }

  /* ---- what each step shows ---- */

  const visible = steps.filter((s) => s !== "hello");
  // A short track that fills as you go; on the hello step it is empty and says how long.
  const progress = (
    <p className="auth-progress">
      <span className="auth-progress__track" aria-hidden="true">
        <span
          className="auth-progress__fill"
          style={{ width: `${(index / visible.length) * 100}%` }}
        />
      </span>
      <span>{step === "hello" ? "About a minute" : `Step ${index} of ${visible.length}`}</span>
    </p>
  );

  const first_ = firstName(answers.name);
  // The question, one or two lines (the second in the accent), and at most one line of help.
  let title: string[];
  let lead_: ReactNode = null;
  let body: ReactNode = null;
  let primary = "Continue";
  let secondary: ReactNode = null;

  switch (step) {
    case "hello":
      title = ["Hi, I'm polvera.", "Let's get you set up."];
      lead_ = <p>Your own team of AI agents, running on this computer.</p>;
      primary = "Let's start";
      break;

    case "you":
      title = ["First, who are you?"];
      lead_ = <p>Your account stays on this computer.</p>;
      body = (
        <>
          {resumed && answers.password === "" ? (
            <Banner tone="info" title="Picking up where you left off.">
              Type your password once more: polvo never keeps it while you set up.
            </Banner>
          ) : null}
          <Input
            label="Your name"
            autoComplete="name"
            value={answers.name}
            onChange={(e) => set("name", e.target.value)}
            maxLength={80}
            error={errors.name}
          />
          <Input
            label="Email"
            type="email"
            inputMode="email"
            autoComplete="username"
            hint="You'll sign in with it."
            value={answers.email}
            onChange={(e) => set("email", e.target.value)}
            maxLength={200}
            error={errors.email}
          />
          <PasswordField
            label="Password"
            autoComplete="new-password"
            hint={passwordHint(answers.password)}
            value={answers.password}
            onChange={(e) => set("password", e.target.value)}
            maxLength={200}
            error={errors.password}
          />
        </>
      );
      break;

    case "lead":
      title = ["Meet your main agent."];
      lead_ = <p>The one you'll talk to. Change it any time.</p>;
      body = (
        <>
          <div className="auth-lead-preview" role="group" aria-label="How it will look">
            <AgentAvatar seed={leadSeed} size={56} mood="happy" animated />
            <div className="auth-lead-preview__who">
              <span className="auth-lead-preview__name">{leadName || "Your main agent"}</span>
              <p key={personality.id} className="auth-lead-preview__line">
                {personality.sample}
              </p>
            </div>
          </div>
          <div className="auth-section">
            <Input
              label="Name"
              value={answers.leadName}
              onChange={(e) => set("leadName", e.target.value)}
              maxLength={80}
              error={errors.leadName}
            />
            <div className="auth-suggestions">
              <SuggestionChip
                icon={<Shuffle />}
                onClick={() => set("leadName", nextName(answers.leadName, taken))}
              >
                Another name
              </SuggestionChip>
            </div>
          </div>
          <div className="auth-section">
            <div className="auth-section__head">
              <h2 className="auth-section__title">Face</h2>
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<Shuffle />}
                onClick={() => setFaces(shuffledFaces(leadSeed))}
              >
                More faces
              </Button>
            </div>
            <FacePicker
              label="Face"
              seeds={faces}
              value={leadSeed}
              onChange={(s) => set("leadSeed", s)}
            />
          </div>
          <div className="auth-section">
            <h2 className="auth-section__title">How it talks</h2>
            <ChoiceList
              label="How it talks"
              value={personality.id}
              onChange={(v) => set("personality", v)}
              choices={PERSONALITIES.map((p) => ({
                value: p.id,
                label: p.label,
                description: p.line,
              }))}
            />
          </div>
        </>
      );
      break;

    case "team":
      title = lead ? [`Who's on ${leadName}'s team?`] : ["Pick your first agents."];
      lead_ = (
        <p>{lead ? `${leadName} hands them the work. Pick any.` : "Change them any time."}</p>
      );
      body = (
        <>
          <CheckList
            label={lead ? `${leadName}'s team` : "Your first agents"}
            values={team.map((s) => s.id)}
            onChange={(v) => set("team", v)}
            choices={status.starters.map((s) => ({
              value: s.id,
              label: s.name,
              description: s.job,
              leading: <AgentAvatar seed={s.avatarSeed} size={44} />,
            }))}
          />
          {team.length === 0 ? (
            <p className="auth-note auth-note--start" role="status">
              {lead
                ? `${leadName} works alone for now.`
                : "No one yet. You can make your own later."}
            </p>
          ) : null}
        </>
      );
      break;

    case "space":
      title = first_
        ? [`Nice to meet you, ${first_}.`, "Name your first space."]
        : ["Name your first space."];
      lead_ = <p>One project, with its own agents and chats.</p>;
      body = (
        <>
          <Input
            label="Space name"
            placeholder="e.g. Side project"
            value={answers.spaceName}
            onChange={(e) => set("spaceName", e.target.value)}
            maxLength={80}
            error={errors.spaceName}
          />
          <div className="auth-suggestions" role="group" aria-label="Ideas for a name">
            {spaceSuggestions(answers.name).map((s) => (
              <SuggestionChip key={s} onClick={() => set("spaceName", s)}>
                {s}
              </SuggestionChip>
            ))}
          </div>
        </>
      );
      break;

    case "code":
      title = ["Your setup code, please."];
      lead_ = <p>It proves this copy of polvo is yours.</p>;
      body = (
        <PasswordField
          label="Setup code"
          autoComplete="off"
          hint={
            <>
              It's <code>POLVO_SETUP_TOKEN</code> in the <code>.env</code> file.
            </>
          }
          value={answers.setupCode}
          onChange={(e) => set("setupCode", e.target.value)}
          maxLength={200}
          error={codeError ?? errors.setupCode}
        />
      );
      break;

    case "check":
      title = canThink
        ? ["This computer is ready."]
        : ["Your agents need a program to think with."];
      lead_ = <p>Like Claude Code or Cursor. polvo only looks; it never installs one.</p>;
      body = (
        <>
          <RowGroup title="On this computer" aria-busy={recheck.isPending || undefined}>
            {status.harnesses.map((h) => (
              <HarnessRow key={h.id} harness={h} othersReady={canThink} />
            ))}
          </RowGroup>
          <p className="auth-live" role="status">
            {recheck.isSuccess ? summarise(status.harnesses) : ""}
          </p>
          {recheck.isError ? (
            <Banner tone="danger" title="Couldn't check again.">
              polvo didn't answer. Try once more in a moment.
            </Banner>
          ) : null}
          {!canThink ? (
            <Banner tone="warning" title="None is ready yet.">
              Follow a line above, then check again. Or carry on: your agents answer once one is
              ready.
            </Banner>
          ) : null}
        </>
      );
      if (canThink) {
        secondary = (
          <Button variant="ghost" loading={recheck.isPending} onClick={() => recheck.mutate()}>
            Check again
          </Button>
        );
      } else {
        primary = "Check again";
        secondary = (
          <Button variant="secondary" onClick={next}>
            Continue without one
          </Button>
        );
      }
      break;

    case "ready": {
      title = target ? [`${target.name} is ready to meet you.`] : ["That's everything."];
      lead_ = <p>Tap a row to change it.</p>;
      const thinks = readyHarnesses(status).map((h) => h.name);
      body = (
        <>
          <RowGroup title="Your setup">
            <NavRow
              icon={<UserRound />}
              label="You"
              description={`${answers.name.trim()} · ${answers.email.trim()}`}
              onClick={() => go("you")}
            />
            {lead ? (
              <NavRow
                icon={<AgentAvatar seed={leadSeed} size={32} />}
                label="Main agent"
                description={`${leadName} · ${personality.label}`}
                onClick={() => go("lead")}
              />
            ) : null}
            {status.starters.length > 0 ? (
              <NavRow
                icon={<UsersRound />}
                label={lead ? "Its team" : "First agents"}
                description={
                  team.length > 0
                    ? listNames(team.map((s) => s.name))
                    : lead
                      ? `Nobody yet: ${leadName} works alone`
                      : "None yet: you'll make your own"
                }
                onClick={() => go("team")}
              />
            ) : null}
            <NavRow
              icon={<Building2 />}
              label="First space"
              description={answers.spaceName.trim()}
              onClick={() => go("space")}
            />
            <NavRow
              icon={<Cpu />}
              label="Thinks with"
              description={thinks.length > 0 ? thinks.join(", ") : "Nothing yet: set it up later"}
              onClick={() => go("check")}
            />
          </RowGroup>
          {target && canThink ? (
            <Textarea
              label={`Your first message to ${target.name}`}
              hint="Send it as it is, or make it yours."
              value={message}
              onChange={(e) => set("message", e.target.value)}
              autosize
              rows={3}
              maxLength={4000}
            />
          ) : null}
          {target && !canThink ? (
            <Banner tone="info" title={`${target.name}'s chat will be waiting.`}>
              It answers once Claude Code or Cursor is ready here.
            </Banner>
          ) : null}
          {failure ? (
            <FailureBanner
              failure={failure}
              onSignIn={() => {
                enterApp();
                void navigate("/sign-in", { replace: true });
              }}
              onRetry={() => finish(Boolean(target && canThink))}
            />
          ) : null}
        </>
      );
      if (target && canThink) {
        primary = `Say hi to ${target.name}`;
        secondary = (
          <Button variant="secondary" disabled={complete.isPending} onClick={() => finish(false)}>
            Open the chat without sending
          </Button>
        );
      } else if (target) primary = `Open ${target.name}'s chat`;
      else primary = "Open polvo";
      break;
    }
  }

  /* ---- polvera: what it does on this step ---- */

  // The main agent joins polvera once it has a face (from its team onwards); polvera still hosts.
  const leadMade = lead !== null && index > steps.indexOf("lead");
  const guest = leadMade ? (
    <AgentAvatar
      seed={leadSeed}
      size={step === "ready" ? 56 : 44}
      mood={step === "ready" ? "happy" : "calm"}
      state={complete.isPending ? "working" : "idle"}
      animated
    />
  ) : null;

  const reaction: PolveraReaction =
    complete.isPending || recheck.isPending
      ? "think"
      : failure || (step === "check" && !canThink)
        ? "shrug"
        : step === "hello"
          ? "wave"
          : step === "ready"
            ? "celebrate"
            : dir === "forward"
              ? "nod"
              : "rest";
  const said = title.join(" ");
  // polvera plays a cue when its key changes, so typing on a step never replays it.
  const cue: PolveraCue = {
    key: `${step}|${reaction}`,
    reaction,
    ...(reaction === "think" ? {} : { say: said }),
  };

  const tabTitle =
    step === "hello" ? "Set up polvo" : `Set up polvo: step ${index} of ${visible.length}`;

  return (
    <AuthFrame tabTitle={tabTitle} top={progress}>
      <div className="auth-step" data-dir={dir}>
        <Host
          ref={titleRef}
          size={step === "hello" ? "hero" : "companion"}
          cue={cue}
          guest={guest}
          wordsKey={step}
          title={title.map((line, i) => (
            <span key={i} className="auth-title__line">
              {i > 0 ? " " : null}
              {line}
            </span>
          ))}
          lead={lead_}
        />
        <FormStack key={step} className="auth-form" onSubmit={submit} aria-label={said}>
          <div ref={bodyRef} className="auth-form__body">
            {body}
          </div>
          <div className={step === "hello" ? "auth-actions auth-actions--hero" : "auth-actions"}>
            {index > 0 ? (
              <Button variant="ghost" className="auth-actions__back" onClick={back}>
                Back
              </Button>
            ) : null}
            <div className="auth-actions__go">
              {secondary}
              <Button
                type="submit"
                variant="primary"
                size={step === "hello" ? "lg" : undefined}
                loading={
                  (step === "ready" && complete.isPending) ||
                  (step === "check" && !canThink && recheck.isPending)
                }
              >
                {primary}
              </Button>
            </div>
          </div>
        </FormStack>
      </div>
    </AuthFrame>
  );
}

function passwordHint(password: string): string {
  if (password.length === 0) return `${MIN_PASSWORD} characters or more.`;
  if (password.length < MIN_PASSWORD) {
    const left = MIN_PASSWORD - password.length;
    return `${left} more to go.`;
  }
  return "Long enough.";
}

/** One program polvo looked for, in the owner's words. */
function HarnessRow({ harness: h, othersReady }: { harness: HarnessCheck; othersReady: boolean }) {
  const [badge, line] = h.ready
    ? [<Badge variant="success">Ready</Badge>, `${h.name} is installed and signed in.`]
    : h.installed
      ? [
          <Badge variant="warning">Needs sign-in</Badge>,
          `${h.name} is installed but not signed in.`,
        ]
      : [
          <Badge>{othersReady ? "Optional" : "Not installed"}</Badge>,
          `${h.name} is not installed.`,
        ];
  return (
    <div className="auth-harness" data-ready={h.ready || undefined}>
      <div className="auth-harness__text">
        <span className="auth-harness__name">{h.name}</span>
        <span className="auth-harness__line">{line}</span>
        {!h.ready && h.hint ? <span className="auth-harness__hint">{h.hint}</span> : null}
      </div>
      {badge}
    </div>
  );
}

function summarise(harnesses: HarnessCheck[]): string {
  const ready = harnesses.filter((h) => h.ready).map((h) => h.name);
  return ready.length > 0
    ? `Checked again: ${ready.join(" and ")} ${ready.length === 1 ? "is" : "are"} ready.`
    : "Checked again: nothing is ready yet.";
}

function FailureBanner({
  failure,
  onSignIn,
  onRetry,
}: {
  failure: Failure;
  onSignIn: () => void;
  onRetry: () => void;
}) {
  if (failure.kind === "taken")
    return (
      <Banner
        tone="warning"
        title="This install is already set up."
        action={
          <Button size="sm" onClick={onSignIn}>
            Go to sign in
          </Button>
        }
      >
        Someone finished first, maybe in another tab. Sign in with that account.
      </Banner>
    );
  if (failure.kind === "rejected")
    return (
      <Banner tone="danger" title="polvo didn't accept one of the answers.">
        {failure.message} Check the steps above and try again.
      </Banner>
    );
  if (failure.kind === "refused")
    return (
      <Banner
        tone="danger"
        title="polvo didn't finish setup."
        action={
          <Button size="sm" onClick={onRetry}>
            Try again
          </Button>
        }
      >
        {failure.message}
      </Banner>
    );
  return (
    <Banner
      tone="danger"
      title="Couldn't reach polvo."
      action={
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      Your answers are all still here.
    </Banner>
  );
}
