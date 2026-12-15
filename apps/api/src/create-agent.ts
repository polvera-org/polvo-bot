// Creating an agent: the one path POST /api/agents and the hire proposal's apply share.
import { inAgentsTx, isUniqueViolation, listAgents } from "@polvo/db";
import type { AgentOps } from "@polvo/db";
import type { SpaceRef } from "@polvo/kernel";
import { POLVO_AVATAR_SEED, randomAvatarSeed, syncTraits, traitsInInstructions } from "@polvo/shared";
import type { AgentInput } from "@polvo/shared";

import { auditAutonomy } from "./agent-autonomy.js";
import type { ApiDeps } from "./deps.js";
import { microusdOrNull } from "./dto/map.js";
import { conflict } from "./http/errors.js";
import { agentSlugOf } from "./market/service.js";

/** The default folder and the extra ones from a create or patch body (see `foldersOf` in the routes). */
export interface AgentFolders {
  defaultWorkspaceId: string | null;
  extras: string[];
}

/**
 * The look of an agent made without one: the space's first live agent is Polvo itself (the seed
 * `polvo`, the lagoon octopus of the app icon); every later one a random seed, so a new agent is a
 * new character rather than one its name happens to hash to. Renaming never changes it.
 */
export async function newAvatarSeed(space: SpaceRef): Promise<string> {
  if ((await listAgents(space)).length === 0) return POLVO_AVATAR_SEED;
  return randomAvatarSeed();
}

export interface CreateAgentOptions {
  /** Already resolved: the body's value, else the default for the harness and the creator. */
  autonomy: boolean;
  /** The user the audit rows are written for. */
  actorId: string;
  folders: AgentFolders;
  /** Written as the `agent.diagnostics` audit row when the body turns it on. */
  auditDiagnostics?: (tx: AgentOps, agentId: string) => Promise<void>;
  /** Run inside this transaction instead of opening one; the caller opens the chat after commit. */
  tx?: AgentOps;
}

/**
 * Creates the agent, its skills, credentials and folders in one transaction (the caller's when
 * `tx` is given). The slug is the body's, or the name's with up to 20 tries on a clash. Returns
 * the id and `openChat`, which starts the chat agent's thread (a no-op for a non-chat agent); it
 * has run already when this function opened the transaction itself.
 */
export async function createAgentFrom(
  space: SpaceRef,
  deps: Pick<ApiDeps, "engine" | "redactor">,
  b: AgentInput,
  o: CreateAgentOptions,
): Promise<{ id: string; openChat: () => Promise<void> }> {
  // The chosen traits are kept as the style block of the instructions (shared `agentStyle.ts`).
  const instructions = b.traits.length
    ? syncTraits(b.instructions, traitsInInstructions(b.instructions), b.traits)
    : b.instructions;
  const avatarSeed = b.avatarSeed ?? (await newAvatarSeed(space));
  const { autonomy, folders } = o;
  const run = async (tx: AgentOps): Promise<string> => {
    const base = b.slug ?? agentSlugOf(b.name);
    let created = null;
    for (let n = 1; n < 20 && !created; n++) {
      const slug = n === 1 ? base : `${base.slice(0, 36)}-${n}`;
      try {
        created = await tx.attempt(() =>
          tx.createAgent({
            name: b.name,
            slug,
            description: b.job,
            instructions,
            harness: b.harness,
            model: b.model,
            allowedTools: b.allowedTools,
            avatarSeed,
            directChat: b.directChat,
            defaultWorkspaceId: folders.defaultWorkspaceId,
            runCapMicrousd: microusdOrNull(b.perRunLimitUsd),
            weekCapMicrousd: microusdOrNull(b.weeklyLimitUsd),
            characterStyle: b.characterStyle,
            characterLook: b.characterLook,
            voiceId: b.voiceId,
            compactAtPct: b.compactAtPct,
            // The owner's own act (design 12.5): only this route, the patch, setup and the
            // first install of the core main agent (`market/install.ts`) write it.
            ...(b.canLead !== undefined ? { canLead: b.canLead } : {}),
            ...(autonomy ? { autonomy: true } : {}),
            ...(b.canReadDiagnostics ? { canReadDiagnostics: true } : {}),
          }),
        );
      } catch (err) {
        if (!isUniqueViolation(err) || b.slug) throw err;
      }
    }
    if (!created) throw conflict("Pick another name for the agent.");
    await tx.setAgentSkills(created.id, b.skills);
    await tx.setAgentCredentials(created.id, b.credentialIds);
    await tx.setAgentWorkspaces(created.id, folders.extras, folders.defaultWorkspaceId);
    if (b.canReadDiagnostics && o.auditDiagnostics) await o.auditDiagnostics(tx, created.id);
    if (autonomy) await auditAutonomy(tx, deps, o.actorId, created.id, true, b.harness);
    return created.id;
  };
  const id = o.tx ? await run(o.tx) : await inAgentsTx(space, run);
  // A chat agent's thread exists from the start, so it shows in the chat list at once.
  const openChat = async () => {
    if (b.directChat) await deps.engine.threads.open(space, id);
  };
  if (!o.tx) await openChat();
  return { id, openChat };
}
