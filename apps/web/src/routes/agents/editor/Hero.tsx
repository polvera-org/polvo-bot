import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { DiceFiveIcon } from "@phosphor-icons/react/dist/csr/DiceFive";
import { silhouetteSpecForSeed } from "@polvo/character";
import { normalizeAvatarSeed, randomAvatarSeed } from "@polvo/shared";
import {
  AgentAvatar,
  AgentCharacter,
  agentAvatarFeeling,
  Button,
  Icon,
  Input,
  type AgentAvatarMood,
} from "@polvo/ui";
import { useEffect, useRef, useState, type Ref } from "react";

import { lookName } from "../../auth/lead";
import { blankSeedOf, seedOf, type EditorForm, type FormErrors } from "./form";

/**
 * Fresh looks to choose from, as the character engine draws them. A look is only a seed (that is
 * what gets saved); these are rolled until each is a different shape in a different colour, so the
 * strip shows the range instead of five near-twins.
 */
export function rollMany(
  n: number,
  roll: () => string = randomAvatarSeed,
  besides: readonly string[] = [],
): string[] {
  const out: string[] = [];
  /* never a twin of a look already on offer (the one the strip opened with) */
  const shapes = new Set(besides.map((s) => silhouetteSpecForSeed(s).shape));
  const colors = new Set(besides.map((s) => silhouetteSpecForSeed(s).color));
  for (let tries = 0; out.length < n && tries < n * 12; tries++) {
    const seed = roll();
    const { shape, color } = silhouetteSpecForSeed(seed);
    if (shapes.has(shape) || colors.has(color)) continue;
    shapes.add(shape);
    colors.add(color);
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
 * The top of the editor: the agent as it will look, big and alive, and its look as a seed the
 * owner can pick from the strip, randomize, type, or reset (to the name for a new agent, to the
 * slug for a saved one). The seed is the one source
 * of how the agent looks on every screen; renaming never changes it. Then the only two things a
 * new agent needs, its name and what it is for.
 */
export function Hero({
  form,
  errors,
  editing,
  busy,
  onChange,
  nameRef,
  jobRef,
  slug,
}: {
  form: EditorForm;
  errors: FormErrors;
  editing: boolean;
  /** The helper or a save is working: the character looks busy. */
  busy: boolean;
  onChange: (patch: Partial<EditorForm>) => void;
  nameRef?: Ref<HTMLInputElement>;
  jobRef?: Ref<HTMLInputElement>;
  /** The saved agent's slug: what "Reset" goes back to. A new agent's comes from its name. */
  slug?: string;
}) {
  const seed = seedOf(form, slug);
  // The look the form opened with, kept in the strip so picking another never loses it.
  const [home] = useState<string>(seed);
  const [candidates, setCandidates] = useState(() => rollMany(5, randomAvatarSeed, [home]));
  const [startled, setStartled] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const drawn = normalizeAvatarSeed(seed);
  const looks = [home, ...candidates.filter((c) => c !== home)];
  const choose = (s: string) => onChange({ seed: s });
  const named = form.name.trim() !== "";
  const mood: AgentAvatarMood = startled ? "happy" : !named ? "sleepy" : "calm";
  const feeling = agentAvatarFeeling(busy ? "working" : "idle", mood);
  const resetTo = blankSeedOf(form, slug);

  const randomize = () => {
    const next = rollMany(5, randomAvatarSeed, [home]);
    setCandidates(next);
    choose(next[0]!);
    setStartled(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStartled(false), 900);
  };

  return (
    <div className="agent-editor__hero">
      <div className="agent-editor__stage">
        <AgentCharacter
          className="agent-editor__character"
          seed={seed}
          name={`${named ? form.name.trim() : "Your new agent"}: ${lookName(seed)}`}
          size={160}
          alive
          state={feeling.state}
          emotion={feeling.emotion}
          data-testid="agent-character"
          data-seed={drawn}
        />
        <p className="agent-editor__caption" data-testid="agent-caption">
          {caption(form.name, form.job, editing)}
        </p>
      </div>

      <div className="agent-editor__looks" role="group" aria-label="Pick a look">
        {looks.map((s, i) => (
          <button
            key={s}
            type="button"
            className="agent-editor__look"
            aria-pressed={normalizeAvatarSeed(s) === drawn}
            aria-label={`Look ${i + 1}: ${lookName(s)}`}
            onClick={() => choose(s)}
          >
            <AgentAvatar seed={s} size={44} />
          </button>
        ))}
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Icon icon={DiceFiveIcon} />}
          onClick={randomize}
        >
          Randomize
        </Button>
      </div>

      <div className="agent-editor__seed">
        <Input
          label="Look seed"
          hint={`The same seed is the same character on every screen. Renaming keeps the look. Empty: “${resetTo}”.`}
          value={form.seed ?? ""}
          maxLength={100}
          autoComplete="off"
          spellCheck={false}
          placeholder={resetTo}
          error={errors.seed}
          onChange={(e) => onChange({ seed: e.target.value })}
        />
        <Button
          variant="ghost"
          size="sm"
          className="agent-editor__seed-reset"
          leadingIcon={<Icon icon={ArrowCounterClockwiseIcon} />}
          disabled={drawn === normalizeAvatarSeed(resetTo)}
          onClick={() => choose(resetTo)}
        >
          {/* a saved agent's default is its slug, which a rename does not change */}
          {slug ? "Reset to default" : "Reset to name"}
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
