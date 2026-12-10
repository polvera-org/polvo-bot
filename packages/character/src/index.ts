/*
 * The Polvo character engine. `contract.ts` is what every character style implements and
 * `registry.ts` the styles an app can pick from. Style `polvo` is one grammar that draws Polvo
 * and every agent: `engine.ts` turns a spec, a size tier, an expression and a clock into path
 * data; `runtime.ts` moves it; `idle.ts` picks what an idle character plays; `parts.tsx` holds the
 * SVG parts and paints a frame into them, and `svg.ts` writes the same parts as markup;
 * `motion.tsx` is the motion switch; `looks.ts` turns a seed into a look and `style.ts` puts it
 * all behind the contract. Style `silhouette` (`silhouette/`) draws each agent as a familiar flat
 * shape with one ink face. `pointer.ts` is the pointer as something a character attends to. React is a peer: the kit (`@polvo/ui`) wraps this in
 * `PolvoCharacter`, `PolvoIcon` and `AgentAvatar`.
 */
export * from "./contract.js";
export * from "./registry.js";
export * from "./engine.js";
export * from "./runtime.js";
export * from "./idle.js";
export * from "./parts.js";
export * from "./svg.js";
export * from "./motion.js";
export * from "./looks.js";
export * from "./style.js";
export * from "./pointer.js";
export * from "./silhouette/index.js";
