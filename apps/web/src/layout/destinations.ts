import {
  Blocks,
  Bot,
  FolderGit2,
  Info,
  KeyRound,
  Network,
  SlidersHorizontal,
  Sparkles,
  Store,
  Wallet,
  type LucideIcon,
} from "lucide-react";

/**
 * Everything tucked into Settings, in the order and words of docs/design/ux.md ("Settings home").
 * Settings home draws these groups; the jump sheet searches them. One list, so the two never
 * disagree. Each label is what the owner would call it; the gloss says what they get.
 */
export interface Destination {
  to: string;
  label: string;
  /** One plain line under the label. No jargon. */
  gloss: string;
  icon: LucideIcon;
  /** Extra words the jump sheet matches ("harness", "token"). */
  keywords?: string;
}

export interface DestinationGroup {
  title: string;
  items: Destination[];
}

export const SETTINGS_GROUPS: readonly DestinationGroup[] = [
  {
    title: "Your team",
    items: [
      {
        to: "/agents",
        label: "Agents",
        gloss: "Who works for you, and how each one is set up",
        icon: Bot,
        keywords: "agent instructions model harness create",
      },
      {
        to: "/skills",
        label: "Skills",
        gloss: "Know-how you can teach to any agent",
        icon: Sparkles,
        keywords: "skill instructions playbook",
      },
      {
        to: "/team",
        label: "Who can ask whom",
        gloss: "Which agents may hand work to which",
        icon: Network,
        keywords: "team hierarchy delegate delegation org chart",
      },
    ],
  },
  {
    title: "Add-ons",
    items: [
      {
        to: "/plugins",
        label: "Plugins",
        gloss: "Extra abilities you have switched on",
        icon: Blocks,
        keywords: "plugin harness channel slack extension",
      },
      {
        to: "/market",
        label: "Marketplace",
        gloss: "Ready-made agents, skills and routines to add",
        icon: Store,
        keywords: "market store install catalog",
      },
    ],
  },
  {
    title: "This space",
    items: [
      {
        to: "/settings/workspaces",
        label: "Folders",
        gloss: "Folders and code projects your agents may work in",
        icon: FolderGit2,
        keywords: "workspace repo repository git folder",
      },
      {
        to: "/settings/credentials",
        label: "Keys & logins",
        gloss: "What your agents sign in with. Kept encrypted.",
        icon: KeyRound,
        keywords: "credentials secret token api key password",
      },
      {
        to: "/settings/budgets",
        label: "Budget",
        gloss: "How much agents may spend before they stop and ask",
        icon: Wallet,
        keywords: "budget cost money limit spend",
      },
    ],
  },
  {
    title: "App",
    items: [
      {
        to: "/settings/general",
        label: "General",
        gloss: "Light or dark, and the space's name",
        icon: SlidersHorizontal,
        keywords: "theme dark light appearance rename",
      },
      {
        to: "/settings/about",
        label: "About",
        gloss: "Version, where polvo runs, signing out",
        icon: Info,
        keywords: "version sign out log out account",
      },
    ],
  },
];
