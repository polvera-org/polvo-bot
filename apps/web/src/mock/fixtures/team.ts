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
    to: "core/noor",
    why: "The main agent asks Noor to pin down what done means.",
  },
  { from: "core/lead", to: "core/bram", why: "The main agent hands code work to Bram." },
  { from: "core/lead", to: "core/wren", why: "The main agent asks Wren to review a change." },
  { from: "core/lead", to: "core/scout", why: "The main agent asks Scout to look something up." },
  {
    from: "core/lead",
    to: "core/juno",
    why: "The main agent asks Juno for a plan before a big job.",
  },
  { from: "core/lead", to: "core/pixel", why: "The main agent hands page work to Pixel." },
  { from: "core/lead", to: "core/quill", why: "The main agent hands writing to Quill." },
  { from: "core/lead", to: "core/sweep", why: "The main agent asks Sweep for housekeeping." },
  { from: "core/juno", to: "core/noor", why: "Juno asks Noor to pin down a vague request." },
  { from: "core/juno", to: "core/scout", why: "Juno asks Scout to find facts before planning." },
  { from: "core/noor", to: "core/scout", why: "Noor asks Scout for facts that settle a question." },
  { from: "core/bram", to: "core/wren", why: "Bram asks Wren to review a finished change." },
  { from: "core/pixel", to: "core/quill", why: "Pixel asks Quill for page copy." },
  { from: "core/quill", to: "core/scout", why: "Quill asks Scout to check a fact." },
];

/**
 * The eight bundled agents, as the demo's "add the ready-made team" puts them in a space (mock
 * only, from the team screen's "Demo states"). Names and jobs are the catalog's.
 */
export const READY_MADE_AGENTS: readonly {
  key: string;
  name: string;
  job: string;
  avatarSeed: string;
}[] = [
  {
    key: "core/juno",
    name: "Juno",
    job: "Breaks a goal into small steps and says what to do first",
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
    name: "Bram",
    job: "Writes and fixes code in your workspace",
    avatarSeed: "bram-builder",
  },
  {
    key: "core/wren",
    name: "Wren",
    job: "Checks a change and says plainly what is wrong",
    avatarSeed: "wren-reviewer",
  },
  {
    key: "core/quill",
    name: "Quill",
    job: "Writes posts, emails, docs and changelogs in your voice",
    avatarSeed: "quill-writer",
  },
  {
    key: "core/scout",
    name: "Scout",
    job: "Looks things up and answers in one page, with sources",
    avatarSeed: "scout-researcher",
  },
  {
    key: "core/pixel",
    name: "Pixel",
    job: "Builds a small website and asks you before it goes live",
    avatarSeed: "pixel-page-maker",
  },
  {
    key: "core/sweep",
    name: "Sweep",
    job: "Tidies up notes, memory and loose ends, and asks before deleting",
    avatarSeed: "sweep-operator",
  },
];
