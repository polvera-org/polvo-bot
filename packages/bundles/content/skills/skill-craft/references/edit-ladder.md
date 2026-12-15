# The edit ladder

Climb it in order whenever you write, change or trim a skill.

## 1. Mechanical failures go to code

If the failure is deterministic (a sum, a format, a schema, a broken link, a missing field, a secret in output), a short script or a check in the repository catches it every time. Prose only lowers the odds. Keep prose for judgment calls.

## 2. Earn its place

Delete every line a capable model already follows without being told: grammar advice, "be helpful", "think step by step", how to use an obvious tool. Each line left should trace to a mistake someone saw, or to a stated preference of the owner.

## 3. Match the form to the failure

| What goes wrong | Weak form | Strong form |
| --- | --- | --- |
| A gate is skipped under pressure | "Try to verify first" | A plain prohibition, and a short table of the excuses it hears with the action each requires |
| The result rambles or varies | "Be clear and structured" | An exact template with named fields |
| A required item is forgotten | A sentence inside a paragraph | A numbered checklist or a required-fields block |
| A rule fires too often or too rarely | "If appropriate" | An observable trigger: "When X happens, do Y" |
| Two rules conflict | Both kept, one marked "important" | One rule, the other deleted |

## 4. Edit in place

Rewrite the section where the rule belongs. Appending notes at the end makes the body longer every time and leaves the old, weaker wording in place to contradict the new one.

## 5. Test before trusting

Run the audit script. For a skill with support files, copy only its folder to an empty scratch folder and run the audit and its scripts there: anything that breaks was reaching outside the skill. For a discipline rule, run the pressure test. Read the skill once as a stranger would: can someone with no context follow it?

## Trimming a long skill

1. List each section and the mistake it prevents. A section with no mistake goes.
2. Move depth (long checklists, examples, rubrics) to a reference file, with a "read this when" line in the body. Any skill can have references, but a proposal cannot add them: they are set through the skills API or by the owner. A proposed skill keeps what it needs in its body, shorter, and the reason says which files would help.
3. Merge rules that say the same thing in different words.
4. Keep the description to triggers. A description that summarises the body makes agents skip reading the body.
