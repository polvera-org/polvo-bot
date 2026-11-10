import { AgentAvatar } from "@polvo/ui";

/**
 * Full-page loading state: Polvo, thinking. No "Loading…" text on screen; the label is for a
 * screen reader. Under "reduce motion" the drawing is still and still says "thinking".
 */
export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="page-center" role="status" aria-label={label}>
      <AgentAvatar seed="" look="polvo" size={72} state="thinking" />
    </div>
  );
}
