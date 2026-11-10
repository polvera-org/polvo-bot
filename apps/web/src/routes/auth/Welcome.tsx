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
import { AuthFrame, Guide } from "./AuthFrame";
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

/** The guide's octopus before the main agent has a face. */
const GUIDE_SEED = "polvo-welcome";

const COUNT = ["no", "One", "Two", "Three", "Four", "Five", "Six", "Seven"];

/**
 * Route `/welcome`: the first run on a fresh install. One question per step, from nothing to the
 * first agent's chat. The step is in the address (`?step=space`), so Back, the browser's back
 * and a reload all land on a step; answers live in this tab (never the password). See DESIGN.md.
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
  const leadSeed = answers.leadSeed ?? lead?.avatarSeed ?? GUIDE_SEED;
  const personality = personalityById(answers.personality);
  const team = chosenTeam(status.starters, answers.team);
  const [faces, setFaces] = useState(() =>
    initialFaces(lead?.avatarSeed ?? GUIDE_SEED, answers.leadSeed),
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
            setCodeError("That setup code doesn't match. Copy it again from the .env file.");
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

  // Once the main agent has a face, it is the one asking: the face you chose greets you at the end.
  const leadMade = lead !== null && index > steps.indexOf("lead");
  const guideSeed = leadMade ? leadSeed : step === "ready" && target ? target.seed : GUIDE_SEED;
  const mood = (() => {
    if (step === "hello" || step === "ready" || step === "lead") return "happy" as const;
    if (step === "check") return canThink ? ("happy" as const) : ("surprised" as const);
    if (step === "space" || step === "team") return "playful" as const;
    return "calm" as const;
  })();
  const avatarState =
    (step === "check" && recheck.isPending) || complete.isPending ? "working" : "idle";

  const visible = steps.filter((s) => s !== "hello");
  const progress =
    step === "hello" ? null : (
      <p className="auth-progress">
        <span className="auth-progress__dots" aria-hidden="true">
          {visible.map((s, i) => (
            <span
              key={s}
              className="auth-progress__dot"
              data-state={i < index - 1 ? "done" : i === index - 1 ? "now" : undefined}
            />
          ))}
        </span>
        <span>
          Step {index} of {visible.length}
        </span>
      </p>
    );

  const first_ = firstName(answers.name);
  let title: ReactNode;
  let intro: ReactNode;
  let body: ReactNode = null;
  let primary = "Continue";
  let secondary: ReactNode = null;

  switch (step) {
    case "hello": {
      title = "Hi. Let's set up polvo.";
      const asks: Partial<Record<StepId, string>> = {
        you: "who you are",
        lead: "your main agent: the one you talk to",
        team: lead ? "who's on its team" : "which agents to start with",
        space: "a name for your first space",
        check: "a quick look at what this computer can run",
      };
      const list = steps.flatMap((s) => asks[s] ?? []);
      intro = (
        <>
          <p>
            polvo is a chat app for directing a team of AI agents. It runs on this computer, and
            what you set up here stays here.
          </p>
          <p>{COUNT[list.length] ?? list.length} short questions, about a minute:</p>
          <ol className="auth-hello-list">
            {list.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ol>
        </>
      );
      primary = "Let's start";
      break;
    }

    case "lead": {
      title = "Now, meet your main agent.";
      intro = (
        <p>
          It's the one you talk to. It answers simple things itself and hands the rest to its team.
          Give it a name, a face and a way of talking. You can change all of it later in Settings.
        </p>
      );
      body = (
        <>
          <div className="auth-lead-preview" role="group" aria-label="How it will look">
            <AgentAvatar seed={leadSeed} size={56} mood="happy" />
            <div className="auth-lead-preview__who">
              <span className="auth-lead-preview__name">{leadName || "Your main agent"}</span>
              <p className="auth-lead-preview__line">{personality.sample}</p>
            </div>
          </div>
          <Input
            label="Its name"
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
              Suggest another name
            </SuggestionChip>
          </div>
          <div className="auth-section">
            <div className="auth-section__head">
              <h2 className="auth-section__title">Its face</h2>
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<Shuffle />}
                onClick={() => setFaces(shuffledFaces(leadSeed))}
              >
                Show other faces
              </Button>
            </div>
            <FacePicker
              label="Its face"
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
    }

    case "team": {
      title = lead
        ? `I'm ${leadName}. Who should be on my team?`
        : "Who do you want to start with?";
      intro = lead ? (
        <p>
          I'll hand work to them and tell you how it went. Pick any, or none: you can add or change
          teammates later in Settings.
        </p>
      ) : (
        <p>These come ready-made. You can rename them, change what they know, or add more later.</p>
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
                ? `Nobody picked: ${leadName} works alone until you add someone.`
                : "Nobody picked: you'll start with an empty team. A new agent needs only a name and a sentence."}
            </p>
          ) : null}
        </>
      );
      break;
    }

    case "you":
      title = "First, who are you?";
      intro = (
        <p>
          This makes the owner account. It lives on this computer only: there is no polvo account
          online, and nothing is sent anywhere.
        </p>
      );
      body = (
        <>
          {resumed && answers.password === "" ? (
            <Banner tone="info" title="Picking up where you left off.">
              polvo never keeps your password while you set up, so type it once more.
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
            hint="You'll sign in with it. polvo never writes to it."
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

    case "space":
      title = first_
        ? `Nice to meet you, ${first_}. What should we call your first space?`
        : "What should we call your first space?";
      intro = (
        <p>
          A space is one team of agents for one company or project, with its own chats. You can add
          more later.
        </p>
      );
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
      title = "One more thing: your setup code.";
      intro = (
        <p>
          This copy of polvo can be reached from other devices, so it asks for a code that proves
          the install is yours.
        </p>
      );
      body = (
        <PasswordField
          label="Setup code"
          autoComplete="off"
          hint={
            <>
              It's the value of <code>POLVO_SETUP_TOKEN</code> in the <code>.env</code> file on the
              computer polvo runs on.
            </>
          }
          value={answers.setupCode}
          onChange={(e) => set("setupCode", e.target.value)}
          maxLength={200}
          error={codeError ?? errors.setupCode}
        />
      );
      break;

    case "check": {
      title = canThink
        ? "This computer is ready for agents."
        : "Your agents need a program to think with.";
      intro = (
        <p>
          Agents think with a program on this computer, like Claude Code or Cursor. polvo looks for
          them; it never installs one or signs in for you.
        </p>
      );
      body = (
        <>
          <RowGroup title="What polvo found" aria-busy={recheck.isPending || undefined}>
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
            <Banner tone="warning" title="None of them is ready yet.">
              Follow the line under one of them, then check again. You can also carry on and do it
              later: everything else works, but your agents can't answer until one is ready.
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
    }

    case "ready": {
      title = target ? `${target.name} is ready to meet you.` : "That's everything.";
      intro = <p>Here's what polvo will set up. Tap anything to change it.</p>;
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
              hint="Keep it or change it. It goes out when you press the button."
              value={message}
              onChange={(e) => set("message", e.target.value)}
              autosize
              rows={3}
              maxLength={4000}
            />
          ) : null}
          {target && !canThink ? (
            <Banner tone="info" title={`${target.name}'s chat will be waiting.`}>
              They can answer once Claude Code or Cursor is ready on this computer.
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

  const tabTitle =
    step === "hello" ? "Set up polvo" : `Set up polvo: step ${index} of ${visible.length}`;

  return (
    <AuthFrame tabTitle={tabTitle} top={progress}>
      <div key={step} className="auth-step">
        <Guide ref={titleRef} seed={guideSeed} title={title} avatar={{ mood, state: avatarState }}>
          {intro}
        </Guide>
        <FormStack
          className="auth-form"
          onSubmit={submit}
          aria-label={typeof title === "string" ? title : undefined}
        >
          <div ref={bodyRef} className="auth-form__body">
            {body}
          </div>
          <div className="auth-actions">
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
  const base = "At least 8 characters. A short sentence you'll remember works well.";
  if (password.length === 0) return base;
  if (password.length < MIN_PASSWORD) {
    const left = MIN_PASSWORD - password.length;
    return `${left} more character${left === 1 ? "" : "s"} to go.`;
  }
  return "Long enough. If you ever forget it, it can be reset from a terminal on this computer.";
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
        Someone finished setup first, maybe in another tab. Sign in with that account.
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
