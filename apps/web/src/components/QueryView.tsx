import { Banner, Button, EmptyState, SkeletonList } from "@polvo/ui";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";

/**
 * The three states every list screen has, drawn the same way everywhere: quiet skeleton rows
 * while loading, a retry banner on failure, an empty state when there is nothing, else children.
 */
export function QueryView<T>({
  query,
  label,
  empty,
  isEmpty = (d) => Array.isArray(d) && d.length === 0,
  children,
}: {
  query: UseQueryResult<T>;
  /** "agents" → "Loading agents", "Couldn't load agents." */
  label: string;
  empty: { icon?: ReactNode; title: string; description?: ReactNode; action?: ReactNode };
  isEmpty?: (data: T) => boolean;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <SkeletonList label={`Loading ${label}`} />;
  if (query.isError) {
    return (
      <Banner
        tone="danger"
        title={`Couldn't load ${label}.`}
        action={
          <Button size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }
  if (isEmpty(query.data)) return <EmptyState {...empty} />;
  return <>{children(query.data)}</>;
}
