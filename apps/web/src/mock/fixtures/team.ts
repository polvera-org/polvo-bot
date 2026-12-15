import type { EdgeRow } from "../types";
import { fid } from "../ids";
import { AGENT, ago, K, SPACE } from "./ids";

const edge = (n: number, spaceId: string, fromAgentId: string, toAgentId: string): EdgeRow => ({
  id: fid(K.edge, n),
  spaceId,
  fromAgentId,
  toAgentId,
  createdAt: ago(10),
});

/**
 * Who may delegate to whom, per fixture space:
 * - COBU: the Shop Assistant asks the Stock Checker (helper only) and the Copywriter.
 * - polvera: Lesson Writer asks Researcher and Reviewer; Researcher asks Reviewer (helper only).
 *   Zine Editor has no lines, so "nobody asks it, it asks nobody" shows too.
 * - Mavu: a chain of two, Release Manager → Builder → Code Reviewer.
 */
export const edges = (): EdgeRow[] => [
  edge(101, SPACE.cobu, AGENT.cobuShop, AGENT.cobuStock),
  edge(102, SPACE.cobu, AGENT.cobuShop, AGENT.cobuCopy),
  edge(201, SPACE.polvera, AGENT.polLesson, AGENT.polResearch),
  edge(202, SPACE.polvera, AGENT.polLesson, AGENT.polReview),
  edge(203, SPACE.polvera, AGENT.polResearch, AGENT.polReview),
  edge(301, SPACE.mavu, AGENT.mavuBuilder, AGENT.mavuReviewer),
  edge(302, SPACE.mavu, AGENT.mavuRelease, AGENT.mavuBuilder),
];

/**
 * The bundled catalog's team shape (`packages/bundles/content/team.json`), by agent key. Copied,
 * because the web app does not depend on `@polvo/bundles`; a test keeps the two equal.
 */
export const CORE_TEAM: readonly { from: string; to: string; why: string }[] = [
  {
    from: "core/lead",
    to: "core/juno",
    why: "The main agent asks the architect for a design before a big job.",
  },
  {
    from: "core/lead",
    to: "core/bram",
    why: "The main agent hands code work to the builder.",
  },
  {
    from: "core/lead",
    to: "core/wren",
    why: "The main agent asks the reviewer to check a change.",
  },
  {
    from: "core/lead",
    to: "core/scout",
    why: "The main agent asks the researcher to look something up or check a fact.",
  },
  {
    from: "core/lead",
    to: "core/quill",
    why: "The main agent hands writing to the writer.",
  },
  {
    from: "core/lead",
    to: "core/pixel",
    why: "The main agent hands visual design to the designer.",
  },
  {
    from: "core/lead",
    to: "core/noor",
    why: "The main agent asks Noor to pin down what done means.",
  },
  {
    from: "core/lead",
    to: "core/sweep",
    why: "The main agent asks Sweep for housekeeping.",
  },
];

/**
 * The nine bundled agents, the main agent first, as the demo's "add the ready-made team" puts them
 * in a space (mock only, from the team screen's "Demo states"). Names and jobs are the catalog's:
 * the catalog's team is hub and spoke, so its lines all start at the main agent.
 */
export const READY_MADE_AGENTS: readonly {
  key: string;
  name: string;
  job: string;
  avatarSeed: string;
}[] = [
  {
    key: "core/lead",
    name: "Ori",
    job: "Your main agent and thinking partner. Talk to it, and it gets the team on the job",
    avatarSeed: "otto-lead",
  },
  {
    key: "core/juno",
    name: "Iza",
    job: "Designs how a change fits together and splits it into steps",
    avatarSeed: "juno-planner",
  },
  {
    key: "core/noor",
    name: "Noor",
    job: "Pins down what you mean, so everyone knows when it is done",
    avatarSeed: "noor-clarifier",
  },
  {
    key: "core/bram",
    name: "Ayan",
    job: "Writes and fixes code in your workspace, test first",
    avatarSeed: "bram-builder",
  },
  {
    key: "core/wren",
    name: "Vero",
    job: "Checks a change, runs it, and says plainly what is wrong",
    avatarSeed: "wren-reviewer",
  },
  {
    key: "core/quill",
    name: "Pena",
    job: "Writes posts, emails, pitches, docs and changelogs in your voice",
    avatarSeed: "quill-writer",
  },
  {
    key: "core/scout",
    name: "Mila",
    job: "Looks things up, checks facts and keeps the docs true, with sources",
    avatarSeed: "scout-researcher",
  },
  {
    key: "core/pixel",
    name: "Pixel",
    job: "Sets the look of a product and shows it as an HTML mockup before anyone builds it",
    avatarSeed: "pixel-page-maker",
  },
  {
    key: "core/sweep",
    name: "Sweep",
    job: "Tidies up notes, memory and loose ends, and asks before deleting",
    avatarSeed: "sweep-operator",
  },
];
