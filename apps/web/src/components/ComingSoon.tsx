import { EmptyState } from "@polvo/ui";
import { Hammer } from "lucide-react";
import type { ReactNode } from "react";

import { PageScaffold, type PageScaffoldProps } from "./PageScaffold";

/**
 * Stand-in for a screen its flow step has not designed yet: the right title, back in the right
 * place, and a note on what will be here. Replace the whole element; keep the route.
 */
export function ComingSoon({
  step,
  children,
  ...scaffold
}: Omit<PageScaffoldProps, "children"> & {
  /** The flow step that owns this screen (`ui-skills`). */
  step: string;
  /** One sentence: what this screen will let the owner do. */
  children?: ReactNode;
}) {
  return (
    <PageScaffold {...scaffold}>
      <EmptyState
        icon={<Hammer />}
        title="Not built yet"
        description={
          <>
            {children} <span className="text-muted">({step})</span>
          </>
        }
      />
    </PageScaffold>
  );
}
