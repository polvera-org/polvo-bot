import { ArrowCircleUpIcon } from "@phosphor-icons/react/dist/csr/ArrowCircleUp";
import { BellIcon } from "@phosphor-icons/react/dist/csr/Bell";
import { BrainIcon } from "@phosphor-icons/react/dist/csr/Brain";
import { FadersIcon } from "@phosphor-icons/react/dist/csr/Faders";
import { FoldersIcon } from "@phosphor-icons/react/dist/csr/Folders";
import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { InfoIcon } from "@phosphor-icons/react/dist/csr/Info";
import { KeyIcon } from "@phosphor-icons/react/dist/csr/Key";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { ShieldCheckIcon } from "@phosphor-icons/react/dist/csr/ShieldCheck";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { SquaresFourIcon } from "@phosphor-icons/react/dist/csr/SquaresFour";
import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/csr/TreeStructure";
import { UserCircleIcon } from "@phosphor-icons/react/dist/csr/UserCircle";
import { UsersThreeIcon } from "@phosphor-icons/react/dist/csr/UsersThree";
import { WalletIcon } from "@phosphor-icons/react/dist/csr/Wallet";
import type { IconGlyph } from "@polvo/ui";

import { house } from "./glyph";

/**
 * Everything tucked into Settings, in the order and words of docs/plans/settings-simplify.md
 * (section 3). Settings home draws `SETTINGS_GROUPS`, the Advanced page draws `ADVANCED_GROUP`,
 * and the jump sheet searches both, so a page behind Advanced is still found by its name. One
 * list, so the three never disagree. Each label is what the owner would call it; the gloss says
 * what they get. Old names stay in `keywords`, so the words people learned still find the page.
 */

/**
 * Whose a page is: this person's (`me`), this team's (`space`) or this install's (`server`).
 * Nothing reads it for behaviour yet; the invite-only servers will show a member only `me` pages.
 */
export type DestinationScope = "me" | "space" | "server";

export interface Destination {
  to: string;
  label: string;
  /** One plain line under the label. No jargon. */
  gloss: string;
  /** A Phosphor glyph in the house weight: draw it bare, or through the kit's `Icon`. */
  icon: IconGlyph;
  /** Extra words the jump sheet matches ("harness", "token"). */
  keywords?: string;
  scope: DestinationScope;
}

export interface DestinationGroup {
  title: string;
  items: Destination[];
}

/** The owner's own page: the first row of Settings, above the groups. */
export const ACCOUNT_DESTINATION: Destination = {
  to: "/settings/account",
  label: "Your account",
  gloss: "Your account, and signing out",
  icon: house(UserCircleIcon),
  keywords: "account me profile email sign out log out delete account",
  scope: "me",
};

export const SETTINGS_GROUPS: readonly DestinationGroup[] = [
  {
    title: "Basics",
    items: [
      {
        to: "/settings/ai",
        label: "AI connection",
        gloss: "What your agents think with",
        icon: house(BrainIcon),
        keywords: "programs program harness claude code codex cursor antigravity pi sign in login install",
        scope: "space",
      },
      {
        to: "/settings/budgets",
        label: "Spending",
        gloss: "How much agents may spend before they stop and ask",
        icon: house(WalletIcon),
        keywords: "budget cost money limit spend",
        scope: "space",
      },
      {
        to: "/settings/notifications",
        label: "Notifications",
        gloss: "What may reach your phone, and on which devices",
        icon: house(BellIcon),
        keywords: "notifications push alerts phone iphone badge",
        scope: "me",
      },
      {
        to: "/settings/general",
        label: "General",
        gloss: "Light or dark, your space's name and time zone",
        icon: house(SlidersHorizontalIcon),
        keywords: "theme dark light appearance rename time zone timezone",
        // The theme is this person's; the space's name and time zone are the team's. The stricter
        // of the two, so a member never renames a space from here.
        scope: "space",
      },
    ],
  },
  {
    title: "Your team",
    items: [
      {
        to: "/agents",
        label: "Agents",
        gloss: "Who works for you, and how each one is set up",
        icon: house(UsersThreeIcon),
        keywords: "agent instructions model harness create",
        scope: "space",
      },
      {
        to: "/skills",
        label: "Skills",
        gloss: "Know-how you can teach to any agent",
        icon: house(SparkleIcon),
        keywords: "skill instructions playbook",
        scope: "space",
      },
      {
        to: "/team",
        label: "Who can ask whom",
        gloss: "Which agents may hand work to which",
        icon: house(TreeStructureIcon),
        keywords: "team hierarchy delegate delegation org chart",
        scope: "space",
      },
    ],
  },
  {
    title: "Connections",
    items: [
      {
        to: "/settings/credentials",
        label: "Keys & logins",
        gloss: "What your agents sign in with. Kept encrypted.",
        icon: house(KeyIcon),
        keywords: "credentials secret token api key password openrouter tavily web search",
        scope: "space",
      },
      {
        to: "/settings/workspaces",
        label: "Folders",
        gloss: "Folders and code projects your agents may work in",
        icon: house(FoldersIcon),
        keywords: "workspace repo repository git folder",
        scope: "space",
      },
      {
        to: "/plugins",
        label: "Plugins",
        gloss: "Extra abilities: Slack, GitHub, voice calls",
        icon: house(PuzzlePieceIcon),
        keywords: "plugin harness channel slack extension add-ons",
        scope: "space",
      },
      {
        to: "/market",
        label: "Marketplace",
        gloss: "Ready-made agents, skills and routines to add",
        icon: house(StorefrontIcon),
        keywords: "market store install catalog",
        scope: "space",
      },
    ],
  },
  {
    title: "More",
    items: [
      {
        to: "/settings/advanced",
        label: "Advanced",
        gloss: "Limits and checks most people never change",
        icon: house(FadersIcon),
        keywords: "advanced expert limits checks",
        scope: "space",
      },
      {
        to: "/settings/updates",
        label: "Updates",
        gloss: "Official releases, and pre-releases for testing",
        icon: house(ArrowCircleUpIcon),
        keywords: "update upgrade release version pre-release",
        scope: "server",
      },
      {
        to: "/settings/about",
        label: "About",
        gloss: "Version, and where Polvo runs",
        icon: house(InfoIcon),
        keywords: "version isolation reload update",
        scope: "server",
      },
    ],
  },
];

/** The rows of `/settings/advanced`: pages most people never open, still one search away. */
export const ADVANCED_GROUP: DestinationGroup = {
  title: "Advanced",
  items: [
    {
      to: "/settings/leads",
      label: "Helpers and merging",
      gloss: "How many helpers a main agent may start, and what it may merge on its own",
      icon: house(GitMergeIcon),
      keywords: "leads and merging lead orchestration children spawn merge limit review lines files conflicts",
      scope: "space",
    },
    {
      to: "/settings/security",
      label: "Network and safety checks",
      gloss: "Where your agents went on the internet, and what was refused",
      icon: house(ShieldCheckIcon),
      keywords: "security network egress hosts refused proxy firewall isolation walls",
      scope: "space",
    },
    {
      to: "/settings/spaces",
      label: "Spaces",
      gloss: "Add another space for a separate team, switch, or archive one",
      icon: house(SquaresFourIcon),
      keywords: "space spaces switch add archive company team",
      scope: "space",
    },
  ],
};

/** Every destination the jump sheet can find: the account, the home's groups, then Advanced. */
export const ALL_DESTINATIONS: readonly Destination[] = [
  ACCOUNT_DESTINATION,
  ...SETTINGS_GROUPS.flatMap((g) => g.items),
  ...ADVANCED_GROUP.items,
];
