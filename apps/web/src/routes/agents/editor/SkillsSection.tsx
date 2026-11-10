import { BookOpenIcon } from "@phosphor-icons/react/dist/csr/BookOpen";
import { PlusIcon } from "@phosphor-icons/react/dist/csr/Plus";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  Banner,
  Button,
  EmptyState,
  FormField,
  Icon,
  IconButton,
  NavRow,
  RowGroup,
  Sheet,
  SkeletonList,
  Switch,
} from "@polvo/ui";
import { useState } from "react";

import type { Skill } from "../../../api";
import { Section } from "../../../components/Section";
import { skillTitle } from "../../../lib/skills";

/**
 * Skills: know-how the agent carries. Attached ones are rows you can remove; a sheet lets you
 * pick more, or write a new one. Writing a new skill leaves the screen, so the half-made agent
 * is kept (see `onNewSkill`).
 */
export function SkillsSection({
  skills,
  attached,
  onChange,
  onNewSkill,
}: {
  skills: {
    data: Skill[] | undefined;
    isPending: boolean;
    isError: boolean;
    refetch: () => unknown;
  };
  attached: string[];
  onChange: (ids: string[]) => void;
  /** Keep the draft and open the skill editor. */
  onNewSkill: () => void;
}) {
  const [open, setOpen] = useState(false);
  const all = skills.data ?? [];
  const mine = attached.map((id) => all.find((s) => s.id === id)).filter((s): s is Skill => !!s);
  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...attached, id] : attached.filter((x) => x !== id));

  return (
    <Section
      id="agent-skills"
      title="Skills"
      description="Know-how you write once and give to any agent: how you review, how you write a listing."
    >
      {skills.isPending ? (
        <SkeletonList rows={2} label="Loading skills" />
      ) : skills.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load your skills."
          action={
            <Button size="sm" onClick={() => void skills.refetch()}>
              Try again
            </Button>
          }
        />
      ) : mine.length > 0 ? (
        <RowGroup>
          {mine.map((s) => (
            <NavRow
              key={s.id}
              icon={<Icon icon={BookOpenIcon} />}
              label={skillTitle(s.name)}
              description={s.description}
              trailing={
                <IconButton
                  icon={<Icon icon={XIcon} />}
                  aria-label={`Remove ${skillTitle(s.name)}`}
                  onClick={() => toggle(s.id, false)}
                />
              }
            />
          ))}
        </RowGroup>
      ) : (
        <p className="agent-editor__muted">
          No skills yet. It works fine without them; add one when it should follow a method.
        </p>
      )}

      <div className="agent-editor__helpers">
        <Button size="sm" leadingIcon={<Icon icon={PlusIcon} />} onClick={() => setOpen(true)}>
          {mine.length > 0 ? "Add or remove skills" : "Add a skill"}
        </Button>
      </div>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Skills for this agent"
        description="Switch on the ones it should use."
        footer={
          <>
            <Button variant="ghost" onClick={onNewSkill}>
              Write a new skill
            </Button>
            <Button variant="primary" onClick={() => setOpen(false)}>
              Done
            </Button>
          </>
        }
      >
        {all.length === 0 ? (
          <EmptyState
            icon={<Icon icon={BookOpenIcon} />}
            title="No skills yet"
            description="A skill is a page of know-how an agent follows. Write one and it shows up here."
            action={<Button onClick={onNewSkill}>Write a skill</Button>}
          />
        ) : (
          <RowGroup note="Writing a new skill keeps this agent as you left it.">
            {all.map((s) => (
              <FormField
                key={s.id}
                layout="row"
                label={skillTitle(s.name)}
                description={s.description}
              >
                {(ids) => (
                  <Switch
                    aria-labelledby={ids.labelId}
                    aria-describedby={ids.describedBy}
                    checked={attached.includes(s.id)}
                    onCheckedChange={(on) => toggle(s.id, on)}
                  />
                )}
              </FormField>
            ))}
          </RowGroup>
        )}
      </Sheet>
    </Section>
  );
}
