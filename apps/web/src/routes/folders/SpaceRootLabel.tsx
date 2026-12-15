import { BooksIcon } from "@phosphor-icons/react/dist/csr/Books";
import type { SpaceFilesRoot } from "@polvo/shared";
import { AgentAvatar, Icon } from "@polvo/ui";

import "./space-root.css";

/** Spoken words for a root row: its name and what it is. Never the handle. */
export function rootWords(root: Pick<SpaceFilesRoot, "kind" | "label">): string {
  if (root.kind === "shared") return "Shared knowledge, notes every agent can read";
  return `${root.label}, agent memory`;
}

/** The avatar or glyph of a root: a still avatar for an agent, Books for shared knowledge. */
export function SpaceRootMedia({ root }: { root: SpaceFilesRoot }) {
  if (root.kind === "agent") {
    return <AgentAvatar seed={root.avatarSeed ?? root.handle} size="xs" animated={false} />;
  }
  return <Icon icon={BooksIcon} className="space-root__glyph" />;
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
