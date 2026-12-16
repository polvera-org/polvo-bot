import type { SkillRow } from "../types";
import { fid } from "../ids";
import { ago, K, OWNER, SKILL, SPACE } from "./ids";

type SkillFixture = Pick<SkillRow, "id" | "spaceId" | "name" | "description" | "body"> &
  Partial<SkillRow>;

const skill = (s: SkillFixture): SkillRow => ({
  files: [],
  isBundled: false,
  bundledVersion: null,
  createdByKind: "user",
  createdById: OWNER.id,
  createdAt: ago(25),
  updatedAt: ago(5),
  ...s,
});

export const skills = (): SkillRow[] => [
  skill({
    id: SKILL.cobuListing,
    spaceId: SPACE.cobu,
    name: "product-listing",
    description: "Draft a product listing: title, three bullets, care notes.",
    body: "# Product listing\n\n1. A title under 60 characters.\n2. Three bullets: material, size, use.\n3. Care notes in one line.\n",
  }),
  skill({
    id: SKILL.cobuVoice,
    spaceId: SPACE.cobu,
    name: "brand-voice",
    description: "Warm, plain, a little playful. No hype words.",
    body: '# Brand voice\n\n- Short sentences.\n- Concrete details over adjectives.\n- Never "amazing", "game-changing", "must-have".\n',
  }),
  skill({
    id: SKILL.polOutline,
    spaceId: SPACE.polvera,
    name: "lesson-outline",
    description: "Outline a lesson: metaphor, diagram, where it breaks, scenario.",
    body: "# Lesson outline\n\n1. **Metaphor**: one image the reader already knows.\n2. **Diagram**: the exact mechanism.\n3. **Where it breaks**: the limits of the metaphor.\n4. **Scenario**: a judgment call the reader makes.\n",
  }),
  skill({
    id: SKILL.polFactCheck,
    spaceId: SPACE.polvera,
    name: "fact-check",
    description: "Check every claim against a source and rate confidence.",
    body: "# Fact check\n\nFor each claim: source, date, confidence (high / medium / low), and why.\n",
  }),
  skill({
    id: SKILL.polDigest,
    spaceId: SPACE.polvera,
    name: "research-digest",
    description: "Summarise a set of articles into a short morning digest.",
    body: "# Research digest\n\nGroup stories by topic. Keep at most five. One line each, with the source.\n",
    isBundled: true,
    bundledVersion: "1.0.0",
    editedSinceInstall: true,
    createdByKind: "agent",
    createdById: "research",
  }),
  skill({
    id: fid(K.skill, 204),
    spaceId: SPACE.polvera,
    name: "build-a-small-site",
    description:
      "Use this when asked to build a small website or a landing page, so it comes out clean and readable.",
    body: "# Build a small site\n\nBefore you write any code, say in one line who the page is for and what they should do next.\n\n## Steps\n1. Sketch the sections in plain words: headline, what it is, why it helps, one button.\n2. Build one page, no frameworks, that works on a phone first.\n3. Use real words, never lorem ipsum.\n4. Check contrast in light and dark, and that every button can be reached by keyboard.\n\n## Rules\n- One main action per page.\n- Keep the page under three screens of scrolling.\n- Say what you could not check.\n",
    isBundled: true,
    bundledVersion: "1.2.0",
    editedSinceInstall: false,
    createdByKind: "agent",
    createdById: "market",
  }),
  skill({
    id: SKILL.mavuReview,
    spaceId: SPACE.mavu,
    name: "code-review",
    description: "Review a diff: correctness, tests, then readability.",
    body: "# Code review\n\n1. Does it do what it says?\n2. Is it tested?\n3. Would a newcomer follow it?\n",
  }),
  skill({
    id: SKILL.mavuNotes,
    spaceId: SPACE.mavu,
    name: "release-notes",
    description: "Turn merged changes into user-facing release notes.",
    body: "# Release notes\n\nGroup by New, Improved, Fixed. Lead with what the user can now do.\n",
  }),
];
