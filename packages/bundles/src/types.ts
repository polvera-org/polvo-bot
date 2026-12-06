import type { Bundle, BundledAgent, BundledAutomation, BundledSkill } from "@polvo/kernel";

export type EntryKind = "agent" | "skill" | "automation";

/** The four trait groups of the trait composer (requirements UX-4), one choice each. */
export interface AgentTraits {
  role: "builder" | "researcher" | "writer" | "reviewer" | "operator" | "planner";
  tone: "plain" | "warm" | "terse";
  autonomy: "ask-first" | "act-and-report";
  detail: "short" | "thorough";
  /** Free expertise tags. */
  expertise: string[];
}

/** What an installer would apply as the agent's budget; the space's defaults apply when the owner declines. */
export interface SuggestedCaps {
  runCapMicrousd: number;
  weeklyCapMicrousd: number;
}

export interface AddedItem {
  kind: EntryKind;
  key: string;
  name: string;
}

/** Marketplace listing for one entry. Not part of the entry's content: changing it never makes a copy "edited". */
export interface Listing {
  key: string;
  kind: EntryKind;
  version: number;
  title: string;
  /** One line: why you would want it. */
  pitch: string;
  /**
   * Exactly what adding it puts in the space, the entry itself first. A routine that asks the main
   * agent (`"main"`) lists no agent here; the API's listing adds the lead and its skills for a
   * space that has no main agent, where adding it installs them.
   */
  adds: AddedItem[];
  /** The same, as one plain sentence. */
  addsText: string;
  /** Plugin ids that must be enabled for it to work. Empty: nothing beyond the core app. */
  needsPlugins: string[];
  tags: string[];
  /** Agents only. */
  traits?: AgentTraits;
  /** Agents only. */
  suggested?: SuggestedCaps;
  /**
   * Agents only: a fresh install has Can lead on (the main agent). Written at install only, never
   * by an update, and not content: the owner's later choice never makes the copy "edited".
   */
  canLead?: boolean;
  /** Automations only: what happens when it is on, in plain words. */
  whenOn?: string;
}

export interface TeamEdge {
  /** Agent key that may hand work over. */
  from: string;
  /** Agent key that receives it. */
  to: string;
  why: string;
}

export interface StarterPick {
  agent: string;
  blurb: string;
  /** Prefilled in the composer on the first-run screen. */
  firstMessage: string;
}

export interface InstallSet {
  agents: string[];
  skills: string[];
  automations: string[];
}

export interface Catalog {
  bundle: Required<Bundle>;
  listings: Listing[];
  listing(key: string): Listing | undefined;
  /** Everything that must be installed with an entry, the entry included. Agent and skill keys only list what exists. */
  installSet(key: string): InstallSet;
  team: TeamEdge[];
  /** The edges whose two agents are both in `installedAgentKeys`. */
  teamFor(installedAgentKeys: Iterable<string>): TeamEdge[];
  starters: StarterPick[];
  /**
   * The main agent first run sets up: the one the owner talks to, which hands work to the
   * starters picked as its team. Null when the content ships none.
   */
  lead: StarterPick | null;
}

export type { BundledAgent, BundledAutomation, BundledSkill };
