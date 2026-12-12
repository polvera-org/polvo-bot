/*
 * The waitlist form, one step at a time. Step 1 saves the email and gets the submission's token;
 * every later step saves on Next or Skip, so a visitor who leaves halfway still counts. Only the
 * email and the Terms block progress. A single choice that is the last question of its step moves
 * on by itself.
 */
import { Button, Checkbox, Input, Textarea } from "@polvo/ui";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { WAITLIST } from "../content";

import { FormsError, type SaveStep } from "./client";
import {
  FORM,
  STEP_COUNT,
  missingRequired,
  orderAll,
  skippedAnswers,
  splitLinks,
  stepAnswers,
  stepTitle,
  toggleMulti,
  visibleFields,
  type Answer,
  type Answers,
  type FormField,
  type FormOption,
} from "./form";

export interface WizardProps {
  save: SaveStep;
  /** What the page captured without asking (capture.ts). */
  hidden: Record<string, string | null>;
  /** The shuffle's source; a test fixes it. */
  random?: () => number;
  onDone?: (email: string) => void;
}

/** How long a tapped choice shows as picked before the step moves on. */
const ADVANCE_MS = 180;

/** The honeypot: off screen and out of the tab order, a plain input on purpose, nobody sees it. */
function Trap(p: { name: string; value: string; onChange: (v: string) => void }) {
  return (
    <input
      className="wl__trap"
      type="text"
      name={p.name}
      tabIndex={-1}
      autoComplete="off"
      aria-hidden="true"
      value={p.value}
      onChange={(e) => p.onChange(e.target.value)}
    />
  );
}

type Failure = "joined" | "held" | "expired" | "email" | "tooMany" | "refused" | "failed";

/** What a failed save means for the visitor. */
function failureOf(error: unknown, hasToken: boolean, step: number): Failure {
  const status = error instanceof FormsError ? error.status : undefined;
  /* the email is on the list already: say so calmly, nothing to retry */
  if (error instanceof FormsError && error.code === "already_joined") return "joined";
  /* steps go out in order, so the server already holds this one (after Back, or a lost
     reply): carry on as if it had just saved, and on the last step the form is done */
  if (status === 409 && hasToken) return "held";
  /* the submission expired: start a new one from the email, answers kept */
  if (status === 410) return "expired";
  /* the server would not take the email the page let through */
  if (status === 422 && step === 1) return "email";
  if (status === 429) return "tooMany";
  /* the server said no (403 origin, 422 answers, 409 with no submission): retrying won't help */
  if (status !== undefined && status < 500) return "refused";
  /* no answer at all (lost connection, timeout), or the server broke: worth another try */
  return "failed";
}

export function Wizard({ save, hidden, random, onDone }: WizardProps) {
  const order = useMemo(() => orderAll(FORM, random), [random]);
  const [step, setStep] = useState(1);
  const [answers, setAnswers] = useState<Answers>({});
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /* why the last save failed (failed), or a calm word that is not a failure (notice); else null */
  const [failed, setFailed] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<ReadonlySet<string>>(new Set());
  const [trap, setTrap] = useState(""); // the honeypot: anything in it came from a bot
  const heading = useRef<HTMLHeadingElement>(null);
  /* true once the visitor has moved between steps: only then does a step take the focus */
  const [moved, setMoved] = useState(false);
  const advance = useRef<number | undefined>(undefined);

  /* a new step takes the focus to its heading, so a screen reader hears where it is */
  useEffect(() => {
    if (moved) heading.current?.focus();
  }, [step, moved]);
  useEffect(() => {
    const timer = advance;
    return () => window.clearTimeout(timer.current);
  }, []);

  const fields = visibleFields(step, answers);
  const last = step === STEP_COUNT;

  function set(name: string, value: Answer) {
    setAnswers((prev) => ({ ...prev, [name]: value }));
    setInvalid((prev) => {
      if (!prev.has(name)) return prev;
      const next = new Set(prev);
      next.delete(name);
      return next;
    });
  }

  /* the server holds this step: on to the next one, or the thanks after the last */
  function moveOn() {
    setMoved(true);
    if (last) onDone?.(String(answers.email ?? "").trim());
    else setStep(step + 1);
  }

  async function send(values: Record<string, Answer>) {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    setNotice(null);
    try {
      const next = await save(
        {
          slug: FORM.slug,
          step,
          answers: values,
          hidden,
          ...(FORM.honeypot ? { honeypot: { name: FORM.honeypot, value: trap } } : {}),
        },
        token,
      );
      setToken(next);
      moveOn();
    } catch (error) {
      const outcome = failureOf(error, token !== null, step);
      if (outcome === "joined") setNotice(WAITLIST.alreadyJoined);
      else if (outcome === "held") moveOn();
      else if (outcome === "expired") {
        setToken(null);
        setStep(1);
        setFailed(WAITLIST.expired);
      } else if (outcome === "email") {
        setInvalid(new Set(fields.filter((f) => f.type === "email").map((f) => f.name)));
      } else setFailed(WAITLIST[outcome]);
    } finally {
      setBusy(false);
    }
  }

  function submit(current: Answers = answers) {
    const missing = missingRequired(step, current);
    if (missing.length > 0) {
      setInvalid(new Set(missing.map((f) => f.name)));
      return;
    }
    void send(stepAnswers(step, current));
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    window.clearTimeout(advance.current);
    submit();
  }

  function choose(field: FormField, value: string) {
    const next = { ...answers, [field.name]: value };
    set(field.name, value);
    const shown = visibleFields(step, next);
    if (shown.at(-1)?.name !== field.name) return;
    window.clearTimeout(advance.current);
    advance.current = window.setTimeout(() => submit(next), ADVANCE_MS);
  }

  function back() {
    window.clearTimeout(advance.current);
    setFailed(null);
    setNotice(null);
    setInvalid(new Set());
    setMoved(true);
    setStep(step - 1);
  }

  return (
    <form className="wl" aria-labelledby="wl-step" noValidate onSubmit={onSubmit}>
      <Progress step={step} />
      {FORM.honeypot && step === 1 ? (
        <Trap name={FORM.honeypot} value={trap} onChange={setTrap} />
      ) : null}
      <h2 id="wl-step" className="wl__title" ref={heading} tabIndex={-1}>
        {stepTitle(step)}
      </h2>

      <div className="wl__fields" key={step}>
        {fields.map((field) => (
          <Field
            key={field.name}
            field={field}
            value={answers[field.name]}
            options={order[field.name] ?? []}
            invalid={invalid.has(field.name)}
            autoFocus={moved && field === fields[0] && field.type === "email"}
            onChange={(value) => set(field.name, value)}
            onChoose={(value) => choose(field, value)}
          />
        ))}
      </div>

      {step === 1 && <p className="wl__hint">{WAITLIST.optionalSteps}</p>}
      {failed ? (
        <p className="wl__failed" role="alert">
          {failed}
        </p>
      ) : null}
      {notice ? (
        <p className="wl__notice" role="status">
          {notice}
        </p>
      ) : null}

      <Actions
        step={step}
        busy={busy}
        onBack={back}
        onSkip={() => {
          window.clearTimeout(advance.current);
          void send(skippedAnswers(step));
        }}
      />
    </form>
  );
}

function Progress({ step }: { step: number }) {
  const text = WAITLIST.progress(step, STEP_COUNT);
  return (
    <div className="wl__progress">
      <span className="eyebrow" aria-live="polite">
        {text}
      </span>
      <span
        className="wl__bar"
        role="progressbar"
        aria-label={text}
        aria-valuemin={1}
        aria-valuemax={STEP_COUNT}
        aria-valuenow={step}
      >
        <span style={{ width: `${(step / STEP_COUNT) * 100}%` }} />
      </span>
    </div>
  );
}

/** Back on the left; Skip (not on the first or last step) and the step's own button on the right. */
function Actions({
  step,
  busy,
  onBack,
  onSkip,
}: {
  step: number;
  busy: boolean;
  onBack: () => void;
  onSkip: () => void;
}) {
  const last = step === STEP_COUNT;
  return (
    <div className="wl__actions">
      {step > 1 ? (
        <Button type="button" variant="ghost" onClick={onBack} disabled={busy}>
          {WAITLIST.back}
        </Button>
      ) : null}
      {step > 1 && <span className="wl__push" />}
      {step > 1 && !last ? (
        <Button type="button" variant="ghost" disabled={busy} onClick={onSkip}>
          {WAITLIST.skip}
        </Button>
      ) : null}
      <Button type="submit" variant="primary" size="lg" loading={busy}>
        {step === 1 ? WAITLIST.continue : last ? WAITLIST.finish : WAITLIST.next}
      </Button>
    </div>
  );
}

function Field({
  field,
  value,
  options,
  invalid,
  autoFocus,
  onChange,
  onChoose,
}: {
  field: FormField;
  value: Answer | undefined;
  options: FormOption[];
  invalid: boolean;
  autoFocus: boolean;
  onChange: (value: Answer) => void;
  onChoose: (value: string) => void;
}) {
  const question = field.name === "fair_price" ? WAITLIST.fairPrice : field.label;
  const label = field.required ? question : <Optional label={question} />;
  switch (field.type) {
    case "email":
      return (
        <Input
          type="email"
          name={field.name}
          autoComplete="email"
          inputMode="email"
          required
          autoFocus={autoFocus}
          placeholder={field.placeholder}
          label={field.label}
          hint={field.help}
          error={invalid ? WAITLIST.emailInvalid : undefined}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "text":
    case "textarea":
      /* a long answer gets room to wrap */
      return field.type === "textarea" || (field.maxLength ?? 0) > 150 ? (
        <Textarea
          name={field.name}
          label={label}
          rows={2}
          maxLength={field.maxLength}
          placeholder={field.placeholder}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          name={field.name}
          label={label}
          maxLength={field.maxLength}
          placeholder={field.placeholder}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "checkbox":
      return (
        <Checkbox
          name={field.name}
          label={splitLinks(field.label).text}
          hint={<Links label={field.label} />}
          checked={value === true}
          error={invalid ? WAITLIST.termsRequired : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
      );
    case "select":
    case "multi":
      return (
        <Choices
          field={field}
          label={label}
          options={options}
          value={value}
          onChange={onChange}
          onChoose={onChoose}
        />
      );
  }
}

function Optional({ label }: { label: string }) {
  return (
    <>
      {label}
      <span className="wl__optional"> {WAITLIST.optional}</span>
    </>
  );
}

/** The pages a label points at ("... (https://polvo.work/terms)"), as links under it. */
function Links({ label }: { label: string }) {
  const { links } = splitLinks(label);
  if (links.length === 0) return null;
  return (
    <>
      {links.map((link, i) => (
        <Fragment key={link.href}>
          {i > 0 ? " · " : null}
          <a href={link.href} target="_blank" rel="noopener">
            {WAITLIST.pages[link.href] ?? link.url}
          </a>
        </Fragment>
      ))}
    </>
  );
}

/**
 * Options to tap. Each is a toggle button (`aria-pressed`) in a labelled group, so Tab walks them
 * and Space or Enter picks one.
 */
function Choices({
  field,
  label,
  options,
  value,
  onChange,
  onChoose,
}: {
  field: FormField;
  label: ReactNode;
  options: FormOption[];
  value: Answer | undefined;
  onChange: (value: Answer) => void;
  onChoose: (value: string) => void;
}) {
  const multi = field.type === "multi";
  const picked = multi ? (Array.isArray(value) ? value : []) : [];
  const full = multi && field.max !== undefined && picked.length >= field.max;
  const labelId = `wl-${field.name}`;
  return (
    <div className="wl__group" role="group" aria-labelledby={labelId}>
      <p id={labelId} className="wl__label">
        {label}
        {field.help ? <span className="wl__help"> {field.help}</span> : null}
      </p>
      <div className={multi ? "wl__choices wl__choices--multi" : "wl__choices"}>
        {options.map((option) => {
          const on = multi ? picked.includes(option.value) : value === option.value;
          const blocked = full && !on && !(field.exclusive ?? []).includes(option.value);
          return (
            <button
              key={option.value}
              type="button"
              className="wl__choice"
              aria-pressed={on}
              aria-disabled={blocked || undefined}
              onClick={() => {
                if (!multi) {
                  if (on) onChange(null);
                  else onChoose(option.value);
                  return;
                }
                onChange(toggleMulti(field, picked, option.value));
              }}
            >
              <span className="wl__mark" aria-hidden="true" />
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
