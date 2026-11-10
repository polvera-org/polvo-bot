/** Starting points for an empty page. Each is a small, complete skill the owner reshapes. */
export interface Template {
  id: string;
  label: string;
  /** One line shown as the chip's meaning. */
  hint: string;
  description: string;
  body: string;
}

export const TEMPLATES: Template[] = [
  {
    id: "checklist",
    label: "A checklist",
    hint: "Things to check, every time.",
    description:
      "Use this when finishing a piece of work, to check it against the list before handing it over.",
    body: `# Before you hand it over

Go through the list in order. Fix what you can; say what you could not.

- [ ] It does what was asked, not something nearby.
- [ ] Names, numbers and dates are right.
- [ ] Nothing is left half-done or marked "later".
- [ ] You can say in one line what changed.

## If an item fails
Fix it, then start the list again from the top.
`,
  },
  {
    id: "house-style",
    label: "A house style",
    hint: "How things should sound and look.",
    description:
      "Use this when writing anything that will be read by other people, so it sounds like us.",
    body: `# How we write

Write to one person, plainly and kindly.

## Do
- Short sentences. Concrete details over adjectives.
- Say what is uncertain.

## Don't
- No hype words ("amazing", "game-changing").
- No exclamation marks.

## Example
Instead of "We are thrilled to announce...", write "Today we are launching...".
`,
  },
  {
    id: "how-to",
    label: "A how-to with steps",
    hint: "A method to follow in order.",
    description: "Use this when asked to do the task described here, step by step.",
    body: `# How to do the thing

Say here, in one line, what this is for and what a finished result looks like.

## Steps
1. Start by understanding the request. Ask one short question if it is unclear.
2. Do the first part, then check it.
3. Do the next part.
4. Finish by saying what you did and what is left.

## Rules
- Ask before anything that cannot be undone.
`,
  },
  {
    id: "small-site",
    label: "Build a small site",
    hint: "For agents that make pages.",
    description:
      "Use this when asked to build a small website or a landing page, so it comes out clean and readable.",
    body: `# Build a small site

Before you write any code, say in one line who the page is for and what they should do next.

## Steps
1. Sketch the sections in plain words: headline, what it is, why it helps, one button.
2. Build one page that works on a phone first. No frameworks unless asked.
3. Use real words, never placeholder text.
4. Check that text is readable in light and dark, and that every button works with a keyboard.

## Rules
- One main action per page.
- Keep it under three screens of scrolling.
- Say what you could not check.
`,
  },
];
