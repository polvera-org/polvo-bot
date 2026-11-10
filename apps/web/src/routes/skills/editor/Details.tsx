import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { Button, Icon, Input, Textarea } from "@polvo/ui";
import type { Ref } from "react";

import { Section } from "../../../components/Section";

/**
 * Name and "use this when…": they come after the writing because they are easier to say once
 * the page exists. The name follows the title until the owner types one; the description gets
 * a plain reason why it matters, and a suggestion to start from.
 */
export function Details({
  name,
  nameFollows,
  description,
  errors,
  canSuggest,
  nameRef,
  descRef,
  onName,
  onDescription,
  onSuggest,
  onBlur,
}: {
  name: string;
  nameFollows: boolean;
  description: string;
  errors: { name?: string | undefined; description?: string | undefined };
  canSuggest: boolean;
  nameRef: Ref<HTMLInputElement>;
  descRef: Ref<HTMLTextAreaElement>;
  onName: (v: string) => void;
  onDescription: (v: string) => void;
  onSuggest: () => void;
  onBlur: (field: "name" | "description") => void;
}) {
  const left = 1024 - description.length;
  return (
    <Section
      id="skill-details"
      title="Name it, and say when to use it"
      description="The name is for you. The line under it is what an agent reads to decide whether to pick this skill up, so it is worth a minute."
    >
      <Input
        ref={nameRef}
        label="Skill name"
        value={name}
        error={errors.name}
        autoComplete="off"
        placeholder="Fact check"
        hint={
          nameFollows && name
            ? "Taken from your title. Change it if you like."
            : "A few plain words."
        }
        onChange={(e) => onName(e.target.value)}
        onBlur={() => onBlur("name")}
      />
      <Textarea
        ref={descRef}
        label="When should an agent use it?"
        autosize
        rows={2}
        value={description}
        error={errors.description}
        placeholder="Use this when someone asks for…"
        hint={
          left < 100
            ? `${left} characters left. Shorter is better: a sentence or two.`
            : "Be specific about the kind of task. A vague line means the skill never gets picked."
        }
        onChange={(e) => onDescription(e.target.value)}
        onBlur={() => onBlur("description")}
      />
      <div className="skill-editor__helpers">
        <Button
          size="sm"
          leadingIcon={<Icon icon={SparkleIcon} />}
          disabled={!canSuggest}
          onClick={onSuggest}
        >
          Suggest one
        </Button>
        {!canSuggest ? <span className="skill-editor__muted">Write a few lines first.</span> : null}
      </div>
    </Section>
  );
}
