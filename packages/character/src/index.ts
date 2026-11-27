/*
 * The Polvo character engine, style `polvo`: one grammar that draws Polvo and every agent.
 * `engine.ts` turns a spec, a size tier, an expression and a clock into path data; `runtime.ts`
 * moves it; `idle.ts` picks what an idle character plays; `parts.tsx` holds the SVG parts and
 * paints a frame into them; `motion.tsx` is the motion switch. React is a peer: the kit
 * (`@polvo/ui`) wraps this in `PolvoCharacter`, `PolvoIcon` and `AgentAvatar`.
 */
export * from "./engine.js";
export * from "./runtime.js";
export * from "./idle.js";
export * from "./parts.js";
export * from "./motion.js";
export * from "./looks.js";
