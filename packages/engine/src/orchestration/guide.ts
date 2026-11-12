// STUB of the `spawn` step. `lead-prompt` rewrites it (design 13.1): what a lead's run is told
// about its children, appended to its instructions through the extension's `guide` hook.

export function leadGuide(): string {
  return "You can start children with spawn. You are woken when they report.";
}
