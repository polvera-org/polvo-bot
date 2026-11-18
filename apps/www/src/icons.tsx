/*
 * Every icon on the page is a Phosphor icon (phosphoricons.com), the product's icon set. They
 * are imported one file each, so the page ships only the icons it draws. Decorative: the words
 * next to an icon, or the control's own label, say what it means.
 */
import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/csr/ArrowRight";
import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { BinocularsIcon } from "@phosphor-icons/react/dist/csr/Binoculars";
import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { ClockIcon } from "@phosphor-icons/react/dist/csr/Clock";
import { DownloadSimpleIcon } from "@phosphor-icons/react/dist/csr/DownloadSimple";
import { ExclamationMarkIcon } from "@phosphor-icons/react/dist/csr/ExclamationMark";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { FolderIcon } from "@phosphor-icons/react/dist/csr/Folder";
import { GearSixIcon } from "@phosphor-icons/react/dist/csr/GearSix";
import { GithubLogoIcon } from "@phosphor-icons/react/dist/csr/GithubLogo";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { GoogleLogoIcon } from "@phosphor-icons/react/dist/csr/GoogleLogo";
import { HammerIcon } from "@phosphor-icons/react/dist/csr/Hammer";
import { HandPalmIcon } from "@phosphor-icons/react/dist/csr/HandPalm";
import { LightningIcon } from "@phosphor-icons/react/dist/csr/Lightning";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import { MoonIcon } from "@phosphor-icons/react/dist/csr/Moon";
import { NotebookIcon } from "@phosphor-icons/react/dist/csr/Notebook";
import { PaperPlaneRightIcon } from "@phosphor-icons/react/dist/csr/PaperPlaneRight";
import { PauseIcon } from "@phosphor-icons/react/dist/csr/Pause";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { PlugIcon } from "@phosphor-icons/react/dist/csr/Plug";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { SealCheckIcon } from "@phosphor-icons/react/dist/csr/SealCheck";
import { SlackLogoIcon } from "@phosphor-icons/react/dist/csr/SlackLogo";
import { SquaresFourIcon } from "@phosphor-icons/react/dist/csr/SquaresFour";
import { SunIcon } from "@phosphor-icons/react/dist/csr/Sun";
import { TargetIcon } from "@phosphor-icons/react/dist/csr/Target";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { UserIcon } from "@phosphor-icons/react/dist/csr/User";

const ICONS = {
  check: CheckIcon,
  hand: HandPalmIcon,
  alert: ExclamationMarkIcon,
  send: PaperPlaneRightIcon,
  open: ArrowUpRightIcon,
  pause: PauseIcon,
  play: PlayIcon,
  clock: ClockIcon,
  bolt: LightningIcon,
  sun: SunIcon,
  moon: MoonIcon,
  you: UserIcon,
  research: BinocularsIcon,
  plan: ListChecksIcon,
  build: HammerIcon,
  review: SealCheckIcon,
  learn: NotebookIcon,
  slack: SlackLogoIcon,
  google: GoogleLogoIcon,
  search: GlobeIcon,
  github: GithubLogoIcon,
  program: TerminalWindowIcon,
  /* the app's places, with the app's own glyphs (apps/web/src/layout/places.ts) */
  chats: ChatCircleIcon,
  overview: SquaresFourIcon,
  pages: FileTextIcon,
  settings: GearSixIcon,
  replay: ArrowCounterClockwiseIcon,
  arrow: ArrowRightIcon,
  /* the office: a folder, and two kinds of context the team can reach */
  folder: FolderIcon,
  skill: PuzzlePieceIcon,
  plug: PlugIcon,
  /* skills in the marketplace */
  write: PencilSimpleIcon,
  done: TargetIcon,
  download: DownloadSimpleIcon,
  window: ArrowSquareOutIcon,
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  size = 16,
  weight = "bold",
}: {
  name: IconName;
  size?: number;
  weight?: "regular" | "bold" | "fill";
}) {
  const Drawn = ICONS[name];
  return <Drawn className="icon" size={size} weight={weight} aria-hidden="true" />;
}
