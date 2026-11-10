/**
 * The trait composer (AGT-3). The catalogue and the style-block rules live in `@polvo/shared`
 * (`agentStyle.ts`), so the API reads an agent's `traits` back from its instructions exactly the
 * way the editor writes them. This file keeps the editor's names.
 */
export {
  AGENT_TRAIT_GROUPS as TRAIT_GROUPS,
  AGENT_TRAITS as TRAITS,
  STYLE_BLOCK_END as BLOCK_END,
  STYLE_BLOCK_START as BLOCK_START,
  ensureTraits,
  syncTraits,
  toggleTrait,
  traitById,
  traitLines,
  traitsInInstructions,
  withoutStyleBlock,
} from "@polvo/shared";
export type {
  AgentTrait as Trait,
  AgentTraitGroup as TraitGroup,
  AgentTraitGroupId as TraitGroupId,
} from "@polvo/shared";
