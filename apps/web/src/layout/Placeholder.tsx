import { EmptyState, PageHeader } from "@polvo/ui";
import type { ReactNode } from "react";

/** Calm stand-in for a view a later step builds. */
export function Placeholder({
  title,
  description,
  icon,
  children,
}: {
  title: string;
  description?: string;
  icon?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="page page--reading">
      <PageHeader title={title} description={description} />
      <EmptyState icon={icon} title="Coming soon" description={children} />
    </section>
  );
}
