import {
  AgentAvatar,
  Banner,
  Button,
  FormStack,
  Icon,
  Input,
  NavRow,
  RowGroup,
  Sheet,
  SkeletonList,
  SuggestionChip,
  agentAvatarSpec,
  usePolvoMotion,
  type PolvoExpression,
} from "@polvo/ui";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { ShuffleIcon } from "@phosphor-icons/react/dist/csr/Shuffle";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";

import {
  ApiError,
  errorMessage,
  useCompleteSetup,
  useEnterApp,
  useSetupStatus,
  type SetupStatus,
} from "../../api";
import { PasswordField } from "../../components/PasswordField";
import { AuthFrame, Host, type HostCue, type HostLine, type HostWho } from "./AuthFrame";
import { CheckList, ChoiceList, LookPicker } from "./ChoiceList";
import {
  PERSONALITIES,
  chosenTeam,
  githubNote,
  initialLooks,
  isPolvoLook,
  leadMessage,
  listNames,
  lookName,
  nextName,
  personalityById,
  shuffledLooks,
} from "./lead";
import { clearHandoff, writeHandoff } from "./start";
import {
  MIN_PASSWORD,
  clearDraft,
  codeFromHash,
  defaultSpaceName,
  emptyAnswers,
  problems,
  readDraft,
  resolveStep,
  stepsFor,
  writeDraft,
  type Answers,
  type FieldErrors,
  type StepId,
} from "./steps";

/** The main agent's look before the template gives one: Polvo's own. */
const FALLBACK_SEED = "polvo";

/**
 * What polvo holds itself to, said before anything is asked. Printed on the page under the form,
 * in plain third person, with no character beside it. Every line is something the app does today.
 */
const DEAL = [
  "Your chats and your account live on this computer.",
  "Publishing and sending wait for your OK.",
  "You see what each job cost, and agents stop at the limits you set.",
];

const COUNT = ["no one", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
/** "a team of four": small counts in words, as people say them. */
const countWords = (n: number) => COUNT[n] ?? String(n);

/** Said under the setup code field: where it comes from, never a variable or a file name. */
const CODE_HINT = "The setup code from the install. The link it printed fills it in for you.";
const CODE_WRONG = "That code doesn't match. Copy it again from what the install printed.";

/**
 * Route `/welcome`: the first run on a fresh install, before the account exists. Two screens:
 * who you are (with Polvo's hello and the deal), then your main agent (its team one "Change"
 * away). Continue on the second makes the account and opens `/start`, which connects a program
 * and says hi. The step is in the address (`?step=lead`), so Back, the browser's back and a
 * reload all land on a step; answers live in this tab (never the password nor the setup code).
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
  const location = useLocation();
  const [params, setParams] = useSearchParams();

  // Answers start from this tab's draft. The password never left memory, so a reload asks again.
  const [draft] = useState(() => readDraft());
  const [answers, setAnswers] = useState<Answers>(() => {
    const a: Answers = { ...emptyAnswers(), ...draft };
    // The main agent starts with the template's name: the short path is Continue.
    if (status.lead && a.leadName.trim() === "") a.leadName = status.lead.name;
    // The installer's link carries the setup code after `#`; read once, never stored.
    if (status.tokenRequired) a.setupCode = codeFromHash(location.hash);
    return a;
  });
  // Take the code out of the address at once, so it is not left in the history or a bookmark.
  useEffect(() => {
    if (codeFromHash(location.hash))
      void navigate({ pathname: location.pathname, search: location.search }, { replace: true });
  }, [location.hash, location.pathname, location.search, navigate]);

  const [furthest, setFurthest] = useState<StepId | null>(draft?.furthest ?? null);
  const steps = useMemo(() => stepsFor(status), [status]);
  const [resumed, setResumed] = useState(() => draft?.furthest === "lead");
  // The main agent may not share a ready-made agent's name: a hand-off finds teammates by name.
  const taken = useMemo(() => status.starters.map((s) => s.name), [status.starters]);
  const rules = { taken, codeRequired: status.tokenRequired, lead: Boolean(status.lead) };

  const step = resolveStep(steps, params.get("step"), answers, rules);
  const index = steps.indexOf(step);
  // Which way the last move went: the words slide in from that side.
  const [dir, setDir] = useState<"forward" | "back">("forward");

  // Keep the address on the step actually shown (an old or deep link lands on an open step).
  useEffect(() => {
    const asked = params.get("step");
    if (step === "you" ? asked !== null : asked !== step)
      setParams(step === "you" ? {} : { step }, { replace: true });
  }, [params, setParams, step]);

  useEffect(() => writeDraft(answers, furthest), [answers, furthest]);

  const [shownErrors, setShownErrors] = useState<Set<StepId>>(new Set());
  const [codeError, setCodeError] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [teamOpen, setTeamOpen] = useState(false);
  const errors: FieldErrors = shownErrors.has(step) ? problems(step, answers, rules) : {};

  const set = <K extends keyof Answers>(key: K, value: Answers[K]) => {
    setAnswers((a) => ({ ...a, [key]: value }));
    if (key === "setupCode") setCodeError(null);
  };

  function go(to: StepId) {
    setDir(steps.indexOf(to) >= index ? "forward" : "back");
    setFurthest((f) => (f && steps.indexOf(f) > steps.indexOf(to) ? f : to));
    void setParams(to === "you" ? {} : { step: to });
  }

  /** Continue: show what is missing, or move on; the last step makes the account. */
  function next() {
    const missing = problems(step, answers, rules);
    if (Object.keys(missing).length > 0) {
      setShownErrors((s) => new Set(s).add(step));
      focusFirstInvalid();
      return;
    }
    setResumed(false);
    const after = steps[index + 1];
    if (after) go(after);
    else finish();
  }

  // Focus: the first field of a step that asks something, otherwise the question itself. The
  // first paint leaves focus where the browser put it, so a phone does not open its keyboard
  // over the hello.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const field = bodyRef.current?.querySelector<HTMLElement>(
      "input:not([type=radio]):not([type=checkbox]), textarea",
    );
    (field ?? titleRef.current)?.focus({ preventScroll: false });
  }, [step]);

  function focusFirstInvalid() {
    requestAnimationFrame(() =>
      bodyRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(),
    );
  }

  /* ---- finishing: the account, then /start ---- */

  const complete = useCompleteSetup();
  const lead = status.lead;
  const leadName = answers.leadName.trim();
  const leadSeed = answers.leadSeed ?? lead?.avatarSeed ?? FALLBACK_SEED;
  const personality = personalityById(answers.personality);
  const team = chosenTeam(status.starters, answers.team);
  const templateSeed = lead?.avatarSeed ?? FALLBACK_SEED;
  const [looks, setLooks] = useState(() => initialLooks(templateSeed, answers.leadSeed));
  const leadSpec = useMemo(() => agentAvatarSpec(leadSeed), [leadSeed]);
  const motion = usePolvoMotion();
  // Who `/start` says hi to: the main agent, or (on a catalog without one) the first agent picked.
  const target = lead
    ? { name: leadName, seed: leadSeed, firstMessage: leadMessage(lead.firstMessage, leadName) }
    : team[0]
      ? { name: team[0].name, seed: team[0].avatarSeed, firstMessage: team[0].firstMessage }
      : null;

  function finish() {
    if (complete.isPending || complete.isSuccess) return;
    setFailure(null);
    complete.mutate(
      {
        setup: {
          name: answers.name.trim(),
          email: answers.email.trim(),
          password: answers.password,
          // Not asked: named for the owner, renamed in General.
          spaceName: defaultSpaceName(answers.name),
          ...(lead
            ? { lead: { name: leadName, avatarSeed: leadSeed, traits: personality.traits } }
            : {}),
          ...(status.starters.length > 0 ? { team: team.map((s) => s.id) } : {}),
          ...(status.tokenRequired ? { setupToken: answers.setupCode.trim() } : {}),
        },
      },
      {
        onSuccess: (r) => {
          clearDraft();
          if (target)
            writeHandoff({
              agentId: r.agentId,
              agentName: target.name,
              avatarSeed: target.seed,
              firstMessage: answers.message ?? target.firstMessage,
            });
          else clearHandoff();
          enterApp();
          void navigate("/start", { replace: true });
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
            setCodeError(CODE_WRONG);
            go("you");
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
    next();
  }

  /* ---- what each step shows ---- */

  let title: HostLine[];
  let lead_: ReactNode = null;
  let body: ReactNode = null;
  const last = index === steps.length - 1;
  const failed = failure ? (
    <FailureBanner
      failure={failure}
      onSignIn={() => {
        enterApp();
        void navigate("/sign-in", { replace: true });
      }}
      onRetry={finish}
    />
  ) : null;

  if (step === "you") {
    title = [
      { text: "Hi, I'm Polvo!", mark: "Polvo!" },
      { text: "First, who are you?", quiet: true },
    ];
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
        {status.tokenRequired ? (
          <PasswordField
            label="Setup code"
            autoComplete="off"
            hint={CODE_HINT}
            value={answers.setupCode}
            onChange={(e) => set("setupCode", e.target.value)}
            maxLength={200}
            error={codeError ?? errors.setupCode}
          />
        ) : null}
        {/* Only one step: Continue makes the account here, so its failure shows here. */}
        {last ? failed : null}
      </>
    );
  } else if (lead) {
    title = [{ text: "Meet your main agent." }];
    lead_ = <p>The one you'll talk to. Rename it any time.</p>;
    body = (
      <>
        {/* How it will show up in a chat: its face, its name, one line in its voice. */}
        <div className="auth-says" role="group" aria-label="How it will look">
          <AgentAvatar seed={leadSeed} size={36} />
          <div className="auth-says__text">
            <span className="auth-says__name">{leadName || "Your main agent"}</span>
            <p key={personality.id} className="auth-says__line">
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
              icon={<Icon icon={ShuffleIcon} size={16} />}
              onClick={() => set("leadName", nextName(answers.leadName, taken))}
            >
              Another name
            </SuggestionChip>
          </div>
        </div>
        <div className="auth-section">
          <div className="auth-section__head">
            <h2 className="auth-section__title polvo-label">Look</h2>
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Icon icon={ShuffleIcon} size={16} />}
              onClick={() => setLooks(shuffledLooks(leadSeed, Math.random, [templateSeed]))}
            >
              More looks
            </Button>
          </div>
          <LookPicker
            label="Look"
            seeds={looks}
            value={leadSeed}
            onChange={(s) => set("leadSeed", s)}
            labelFor={(seed, i) => `Look ${i + 1}: ${lookName(seed)}`}
          />
        </div>
        <div className="auth-section">
          <h2 className="auth-section__title polvo-label">How it talks</h2>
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
        {status.starters.length > 0 ? (
          <RowGroup aria-label="Its team">
            {/* Every starter unless "Change" is opened: picking none is still allowed. */}
            <NavRow
              label={
                team.length > 0
                  ? `${leadName || "It"} starts with a team of ${countWords(team.length)}`
                  : `${leadName || "It"} works alone for now`
              }
              description={
                team.length > 0 ? listNames(team.map((s) => s.name)) : "Add teammates any time."
              }
              value="Change"
              onClick={() => setTeamOpen(true)}
            />
          </RowGroup>
        ) : null}
        {failed}
      </>
    );
  } else {
    // No main agent in the catalog: this step is the team.
    title = [{ text: "Pick your first agents." }];
    lead_ = <p>Change them any time.</p>;
    body = (
      <>
        <TeamChecks status={status} team={team} lead={null} onChange={(v) => set("team", v)} />
        {failed}
      </>
    );
  }

  /* ---- the host: who it is, and what it does on this step ---- */

  // Polvo greets on "you". On the main agent's step the one on stage is that agent, under the
  // name and in the look the owner gives it: never Polvo with a stand-in beside it.
  const made = lead !== null && step === "lead";
  const hostName = made ? leadName || "Your main agent" : "Polvo";
  const who: HostWho =
    made && !isPolvoLook(leadSeed)
      ? { name: hostName, spec: leadSpec, look: leadSeed }
      : { name: hostName };

  const expression: PolvoExpression = complete.isSuccess
    ? "done"
    : complete.isPending
      ? "thinking"
      : failure || codeError
        ? "failed"
        : // with motion off there is no greeting to play, so the still pose is the wave itself
          step === "you" && !motion
          ? "hello"
          : "idle";

  const said = title.map((line) => line.text).join(" ");
  // The host plays a cue when its key changes, so typing on a step never replays it. It waves
  // and spells its name through the hello, and mouths each question.
  const cue: HostCue = {
    key: `${step}|${said}`,
    say: said,
    ...(step === "you" ? { wave: true, spell: true } : {}),
  };

  return (
    <AuthFrame tabTitle="Set up polvo">
      <div className="auth-step" data-dir={dir}>
        <Host
          ref={titleRef}
          size="companion"
          cue={cue}
          expression={expression}
          who={who}
          {...(step === "you" && expression !== "failed" ? { label: "Polvo, saying hello" } : {})}
          wordsKey={step}
          title={title}
          lead={lead_}
        />
        <FormStack key={step} className="auth-form" onSubmit={submit} aria-label={said}>
          <div ref={bodyRef} className="auth-form__body">
            {body}
          </div>
          <div className="auth-actions">
            {index > 0 ? (
              <Button variant="ghost" className="auth-actions__back" onClick={() => go("you")}>
                Back
              </Button>
            ) : null}
            <div className="auth-actions__go">
              <Button type="submit" variant="sky" loading={last && complete.isPending}>
                Continue
              </Button>
            </div>
          </div>
          {step === "you" ? <p className="auth-time">About a minute</p> : null}
        </FormStack>
        {step === "you" ? (
          <section className="auth-deal" aria-labelledby="auth-deal-title">
            <h2 id="auth-deal-title" className="auth-deal__title polvo-label">
              The deal
            </h2>
            <ul className="auth-deal__list">
              {DEAL.map((line) => (
                <li key={line}>
                  <Icon icon={CheckIcon} size={16} />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      {lead ? (
        <Sheet
          open={teamOpen}
          onClose={() => setTeamOpen(false)}
          size="sm"
          title={`Who's on ${leadName ? `${leadName}'s` : "its"} team?`}
          description={`${leadName || "Your main agent"} hands them the work. An agent costs nothing until it is asked something.`}
          footer={
            <Button variant="primary" onClick={() => setTeamOpen(false)}>
              Done
            </Button>
          }
        >
          <TeamChecks
            status={status}
            team={team}
            lead={leadName}
            onChange={(v) => set("team", v)}
          />
        </Sheet>
      ) : null}
    </AuthFrame>
  );
}

/** The starters as a checklist, the picked ones smiling, with what GitHub adds and who is left. */
function TeamChecks({
  status,
  team,
  lead,
  onChange,
}: {
  status: SetupStatus;
  team: ReturnType<typeof chosenTeam>;
  /** The main agent's name, or null on a catalog without one. */
  lead: string | null;
  onChange: (ids: string[]) => void;
}) {
  const note = githubNote(team);
  return (
    <>
      <CheckList
        label={lead !== null ? `${lead}'s team` : "Your first agents"}
        values={team.map((s) => s.id)}
        onChange={onChange}
        choices={status.starters.map((s) => ({
          value: s.id,
          label: s.name,
          description: s.job,
          // The ones picked smile: the drawing agrees with the check.
          leading: (
            <AgentAvatar
              seed={s.avatarSeed}
              size={44}
              {...(team.includes(s) ? { mood: "happy" as const } : {})}
            />
          ),
        }))}
      />
      {team.length === 0 ? (
        <p className="auth-note auth-note--start" role="status">
          {lead !== null
            ? `${lead} works alone for now.`
            : "No one yet. You can make your own later."}
        </p>
      ) : null}
      {note ? <p className="auth-note auth-note--start">{note}</p> : null}
    </>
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
