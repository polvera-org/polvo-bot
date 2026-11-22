import { BellIcon } from "@phosphor-icons/react/dist/csr/Bell";
import { FoldersIcon } from "@phosphor-icons/react/dist/csr/Folders";
import { GitMergeIcon } from "@phosphor-icons/react/dist/csr/GitMerge";
import { InfoIcon } from "@phosphor-icons/react/dist/csr/Info";
import { KeyIcon } from "@phosphor-icons/react/dist/csr/Key";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { ShieldCheckIcon } from "@phosphor-icons/react/dist/csr/ShieldCheck";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/csr/TreeStructure";
import { UsersThreeIcon } from "@phosphor-icons/react/dist/csr/UsersThree";
import { WalletIcon } from "@phosphor-icons/react/dist/csr/Wallet";
import type { IconGlyph } from "@polvo/ui";

import { house } from "./glyph";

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
  /** A Phosphor glyph in the house weight: draw it bare, or through the kit's `Icon`. */
  icon: IconGlyph;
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
        icon: house(UsersThreeIcon),
        keywords: "agent instructions model harness create",
      },
      {
        to: "/skills",
        label: "Skills",
        gloss: "Know-how you can teach to any agent",
        icon: house(SparkleIcon),
        keywords: "skill instructions playbook",
      },
      {
        to: "/team",
        label: "Who can ask whom",
        gloss: "Which agents may hand work to which",
        icon: house(TreeStructureIcon),
        keywords: "team hierarchy delegate delegation org chart",
      },
      {
        to: "/settings/leads",
        label: "Leads and merging",
        gloss: "How many helpers a lead may start, and what it may merge on its own",
        icon: house(GitMergeIcon),
        keywords: "lead orchestration children spawn merge limit review lines files conflicts",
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
        icon: house(PuzzlePieceIcon),
        keywords: "plugin harness channel slack extension",
      },
      {
        to: "/market",
        label: "Marketplace",
        gloss: "Ready-made agents, skills and routines to add",
        icon: house(StorefrontIcon),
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
        icon: house(FoldersIcon),
        keywords: "workspace repo repository git folder",
      },
      {
        to: "/settings/credentials",
        label: "Keys & logins",
        gloss: "What your agents sign in with. Kept encrypted.",
        icon: house(KeyIcon),
        keywords: "credentials secret token api key password",
      },
      {
        to: "/settings/budgets",
        label: "Budget",
        gloss: "How much agents may spend before they stop and ask",
        icon: house(WalletIcon),
        keywords: "budget cost money limit spend",
      },
      {
        to: "/settings/security",
        label: "Security",
        gloss: "Where your agents' network went, and what was refused",
        icon: house(ShieldCheckIcon),
        keywords: "security network egress hosts refused proxy firewall",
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
        icon: house(SlidersHorizontalIcon),
        keywords: "theme dark light appearance rename",
      },
      {
        to: "/settings/notifications",
        label: "Notifications",
        gloss: "What may reach your phone, and on which devices",
        icon: house(BellIcon),
        keywords: "notifications push alerts phone iphone badge",
      },
      {
        to: "/settings/about",
        label: "About",
        gloss: "Version, where Polvo runs, signing out",
        icon: house(InfoIcon),
        keywords: "version sign out log out account",
      },
    ],
  },
];
