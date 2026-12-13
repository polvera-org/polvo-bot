import { sha256Hex } from "@polvo/base/node";
import type { RunSkill } from "@polvo/kernel";

// Compare names and paths by code unit so the digest is independent of the host locale.
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function agentVersionHash(instructions: string, skills: readonly RunSkill[]): string {
  const payload = [...skills]
    .sort((a, b) => byName(a.name, b.name))
    .map((skill) => [
      skill.name,
      skill.description,
      skill.body,
      [...(skill.files ?? [])]
        .sort((a, b) => byName(a.path, b.path))
        .map(({ path, content }) => [path, content]),
    ]);
  return sha256Hex(JSON.stringify([1, instructions, payload]));
}
