import { BooksIcon } from "@phosphor-icons/react/dist/csr/Books";
import { GhostIcon } from "@phosphor-icons/react/dist/csr/Ghost";
import type { SpaceFilesRoot } from "@polvo/shared";
import { AgentAvatar, Icon } from "@polvo/ui";

import "./space-root.css";

/** Spoken words for a root row: its name and what it is. Never the handle. */
export function rootWords(root: Pick<SpaceFilesRoot, "kind" | "label">): string {
  if (root.kind === "shared") return "Shared knowledge, notes every agent can read";
  if (root.kind === "former") return `${root.label}, no longer in this space`;
  return `${root.label}, agent memory`;
}

/** The avatar or glyph of a root: a still avatar for an agent, Books for shared, a dim ghost. */
export function SpaceRootMedia({ root }: { root: SpaceFilesRoot }) {
  if (root.kind === "agent") {
    return <AgentAvatar seed={root.avatarSeed ?? root.handle} size="xs" animated={false} />;
  }
  if (root.kind === "shared") {
    return <Icon icon={BooksIcon} className="space-root__glyph" />;
  }
  return <Icon icon={GhostIcon} className="space-root__glyph space-root__glyph--dim" />;
}

/** A root's label: its media and its name. */
export function SpaceRootLabel({ root }: { root: SpaceFilesRoot }) {
  return (
    <span className="space-root__label" title={rootWords(root)}>
      <SpaceRootMedia root={root} />
      <span className="space-root__name">{root.label}</span>
    </span>
  );
}
