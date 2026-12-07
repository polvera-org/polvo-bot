import { IconButton, PolvoIcon, PolvoWordmark } from "@polvo/ui";

import { CONTROLS, NAV_LINKS } from "../content";
import { Icon } from "../lib/icons";
import type { PageTheme } from "../lib/theme";

import { JoinWaitlist } from "./parts";
import { ThemeToggle } from "./ThemeToggle";

export function TopBar({
  theme,
  onTheme,
  playing,
  onPlaying,
}: {
  theme: PageTheme;
  onTheme: (theme: PageTheme) => void;
  playing: boolean;
  onPlaying: (playing: boolean) => void;
}) {
  return (
    <header className="top">
      <a className="brand" href="#top" aria-label={CONTROLS.home}>
        <PolvoIcon size={40} bare label="" />
        <PolvoWordmark height={22} label="" />
      </a>
      <nav className="top__nav" aria-label="Sections">
        {NAV_LINKS.map((link) => (
          <a key={link.href} href={link.href}>
            {link.label}
          </a>
        ))}
      </nav>
      <div className="top__tools">
        <IconButton
          size="sm"
          aria-label={playing ? CONTROLS.pause : CONTROLS.play}
          icon={<Icon name={playing ? "pause" : "play"} size={16} weight="fill" />}
          onClick={() => onPlaying(!playing)}
        />
        <ThemeToggle theme={theme} onChange={onTheme} />
        <span className="top__open">
          <JoinWaitlist section="top" size="sm" />
        </span>
      </div>
    </header>
  );
}
