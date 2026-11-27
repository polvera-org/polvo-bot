/*
 * The geometry every drawn line on the page shares: the hero's team chart (demo/team-chart.tsx)
 * and the team picture (diagrams/OrgDiagram.tsx) write their paths with these.
 */

/** A coordinate as it is written into a path: one decimal. */
export const px = (n: number) => Math.round(n * 10) / 10;

/** A soft S from a point down to a point: the same curve the app's team picture draws. */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const bend = Math.max(28, (y2 - y1) / 2);
  return `M ${px(x1)} ${px(y1)} C ${px(x1)} ${px(y1 + bend)}, ${px(x2)} ${px(y2 - bend)}, ${px(x2)} ${px(y2)}`;
}
