import { DiceFiveIcon } from "@phosphor-icons/react/dist/csr/DiceFive";
import { AgentAvatar, agentAvatarSpec, Button, Icon, Input } from "@polvo/ui";
import { useEffect, useRef, useState, type Ref } from "react";

import { lookName } from "../../auth/lead";
import { seedOf, type EditorForm, type FormErrors } from "./form";

const roll = () => Math.random().toString(36).slice(2, 8);

/**
 * Fresh looks to choose from, as the character engine draws them. A look is still only a seed
 * (that is what gets saved); these are rolled until each wears a different crayon, so the strip
 * shows the range instead of five near-twins.
 */
export function rollMany(n: number): string[] {
  const out: string[] = [];
  const worn = new Set<string>();
  for (let tries = 0; out.length < n && tries < n * 12; tries++) {
    const seed = roll();
    const crayon = agentAvatarSpec(seed).color;
    if (worn.has(crayon)) continue;
    worn.add(crayon);
    out.push(seed);
  }
  while (out.length < n) out.push(roll());
  return out;
}

/** What the new teammate says about itself. It changes as the owner fills the form in. */
function caption(name: string, job: string, editing: boolean): string {
  const n = name.trim();
  if (!n) return "Hello. What should I be called?";
  const j = job.trim().replace(/[.\s]+$/, "");
  if (!j) return editing ? `I'm ${n}.` : `I'm ${n}. What am I for?`;
  return `I'm ${n}. ${j[0]!.toUpperCase()}${j.slice(1)}.`;
}

/**
 * The top of the editor: the agent as it will look, a way to roll or pick another look, and the
 * only two things a new agent needs, its name and what it is for. The octopus follows the name
 * while the owner types, until they choose a look themselves.
 */
export function Hero({
  form,
  errors,
  editing,
  busy,
  onChange,
  nameRef,
  jobRef,
}: {
  form: EditorForm;
  errors: FormErrors;
  editing: boolean;
  /** The helper or a save is working: the octopus looks busy. */
  busy: boolean;
  onChange: (patch: Partial<EditorForm>) => void;
  nameRef?: Ref<HTMLInputElement>;
  jobRef?: Ref<HTMLInputElement>;
}) {
  const seed = seedOf(form);
  const [candidates, setCandidates] = useState(() => rollMany(5));
  // The look the form opened with, kept in the strip so picking another never loses it. While the
  // look still follows the name there is nothing to keep yet.
  const [home, setHome] = useState<string | null>(form.seed);
  const [startled, setStartled] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const looks = [home ?? seed, ...candidates];
  const choose = (s: string) => {
    setHome((h) => h ?? seed);
    onChange({ seed: s });
  };
  const named = form.name.trim() !== "";
  const mood = startled ? "surprised" : !named ? "sleepy" : form.job.trim() ? "happy" : "calm";

  const shuffle = () => {
    const next = rollMany(5);
    setCandidates(next);
    choose(next[0]!);
    setStartled(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStartled(false), 700);
  };

  return (
    <div className="agent-editor__hero">
      <div className="agent-editor__stage">
        <AgentAvatar
          seed={seed}
          name={named ? form.name.trim() : "Your new agent"}
          size="2xl"
          animated
          state={busy ? "working" : "idle"}
          mood={mood}
        />
        <p className="agent-editor__caption" data-testid="agent-caption">
          {caption(form.name, form.job, editing)}
        </p>
      </div>

      <div className="agent-editor__looks" role="group" aria-label="Pick a look">
        {looks.map((s, i) => (
          <button
            key={i}
            type="button"
            className="agent-editor__look"
            aria-pressed={s === seed}
            aria-label={`Look ${i + 1}: ${lookName(s)}`}
            onClick={() => choose(s)}
          >
            <AgentAvatar seed={s} size={44} mood={s === seed ? "happy" : undefined} />
          </button>
        ))}
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Icon icon={DiceFiveIcon} />}
          onClick={shuffle}
        >
          Shuffle
        </Button>
      </div>

      <div className="agent-editor__basics">
        <Input
          ref={nameRef}
          label="Name"
          value={form.name}
          maxLength={80}
          autoComplete="off"
          placeholder="Researcher"
          error={errors.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
        <Input
          ref={jobRef}
          label="What is it for?"
          hint="One sentence. polvo writes its first instructions from this."
          value={form.job}
          maxLength={200}
          autoComplete="off"
          placeholder="Finds and checks sources for my lessons"
          error={errors.job}
          onChange={(e) => onChange({ job: e.target.value })}
        />
      </div>
    </div>
  );
}
