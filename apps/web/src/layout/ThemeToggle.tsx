import { IconButton } from "@polvo/ui";
import { Moon, Sun } from "lucide-react";

import { applyTheme, resolvedTheme, useTheme } from "../state/theme";

/** One-click light/dark switch. "System" stays available in Settings → General. */
export function ThemeToggle({ className }: { className?: string }) {
  const mode = useTheme();
  const dark = resolvedTheme(mode) === "dark";
  return (
    <IconButton
      className={className}
      icon={dark ? <Sun /> : <Moon />}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      title={dark ? "Light theme" : "Dark theme"}
      size="sm"
      onClick={() => applyTheme(dark ? "light" : "dark")}
    />
  );
}
