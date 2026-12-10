import { AgentCharacter, expressionFeeling, type PolvoExpression } from "@polvo/ui";

/**
 * A character on the page, drawn as in the app: the silhouette its avatar seed draws (`polvo`, the
 * default, is the main bot: the lagoon octopus of the icon). `expression` is the octopus engine's
 * name for a face, so the page's content keeps its words. `label` "" is decorative.
 */
export function Character({
  seed = "polvo",
  size,
  expression = "idle",
  label,
  alive = false,
  className,
}: {
  seed?: string;
  size: number;
  expression?: PolvoExpression;
  label: string;
  alive?: boolean;
  className?: string;
}) {
  return (
    <AgentCharacter
      seed={seed}
      size={size}
      alive={alive}
      {...expressionFeeling(expression)}
      data-expression={expression}
      {...(label ? { name: label } : {})}
      {...(className ? { className } : {})}
    />
  );
}
