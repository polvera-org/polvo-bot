import { IconButton } from "@polvo/ui";

import { CONTROLS } from "../content";
import { Icon } from "../lib/icons";
import type { PageTheme } from "../lib/theme";

export interface ThemeToggleProps {
  theme: PageTheme;
  onChange: (theme: PageTheme) => void;
}

/**
 * One icon button. It shows where a press takes you: the moon in the light theme, the sun in the
 * dark one. Its name says the same in words.
 */
export function ThemeToggle({ theme, onChange }: ThemeToggleProps) {
  const dark = theme === "dark";
  return (
    <IconButton
      size="sm"
      aria-label={dark ? CONTROLS.toLight : CONTROLS.toDark}
      icon={<Icon name={dark ? "sun" : "moon"} size={18} />}
      onClick={() => onChange(dark ? "light" : "dark")}
    />
  );
}
