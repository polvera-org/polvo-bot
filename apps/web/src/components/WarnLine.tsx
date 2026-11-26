import { WarningIcon } from "@phosphor-icons/react/dist/csr/Warning";
import { Icon } from "@polvo/ui";
import type { ReactNode } from "react";

import "./warn-line.css";

/**
 * What a choice costs, said under the control for as long as it holds (a plugin's approvals on
 * automatic, an agent that works without asking on its harness's own sign-in). Flame words on the
 * page, no box.
 */
export function WarnLine({ children }: { children: ReactNode }) {
  return (
    <p className="warn-line" role="status">
      <Icon icon={WarningIcon} size={16} weight="bold" /> <span>{children}</span>
    </p>
  );
}
