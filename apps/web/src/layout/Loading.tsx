import { SkeletonList } from "@polvo/ui";

/** Full-page loading state: quiet skeleton rows, never "Loading…" text. */
export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="page-center">
      <SkeletonList className="page-loading" label={label} />
    </div>
  );
}
