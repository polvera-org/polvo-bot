/*
 * Geometry for fig. 2, the machine diagram, in two hand-placed layouts: `wide` for desktop and
 * `tall` for phones. Nobody can look at a diagram from a test, so the layout is data and
 * `layoutProblems` checks what can be checked with arithmetic: text fits its box, boxes stay
 * inside the drawing and off each other, labels stay off the boxes.
 */

export interface DiagramNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  lines: readonly string[];
  /** Dashed outline: not ours. The wrapped harness. */
  foreign?: boolean;
}

export interface DiagramLabel {
  x: number;
  y: number;
  text: string;
  anchor?: "start" | "middle" | "end";
  /** Reads bottom to top, rotated around (x, y). */
  vertical?: boolean;
}

export interface DiagramEdge {
  /** SVG path data. The arrowhead sits at the end. */
  d: string;
  label?: DiagramLabel;
}

export interface DiagramLegendItem {
  kind: "approval" | "app" | "foreign";
  x: number;
  y: number;
  text: string;
}

export interface DiagramLayout {
  width: number;
  height: number;
  /** Mono size for node lines and the legend; edge labels use `labelSize`. */
  textSize: number;
  labelSize: number;
  titleSize: number;
  nodes: readonly DiagramNode[];
  edges: readonly DiagramEdge[];
  /** Points where the app waits for the owner. */
  approvals: ReadonlyArray<{ x: number; y: number }>;
  legend: readonly DiagramLegendItem[];
}

export const NODE_PAD = 12;
export const APPROVAL_R = 13;
/** Advance width of the mono face, in em. Fragment Mono and the system fallbacks are all 0.6. */
export const MONO_ADVANCE = 0.6;
/** Upper bound for a capital in Archivo 900 at 62% width, in em. Measured from nothing: a guess with headroom. */
export const TITLE_ADVANCE = 0.5;

export const WIDE: DiagramLayout = {
  width: 1180,
  height: 460,
  textSize: 12,
  labelSize: 11,
  titleSize: 22,
  nodes: [
    { id: "you", x: 10, y: 70, w: 130, h: 110, title: "YOU", lines: ["define, plan,", "approve"] },
    {
      id: "chat",
      x: 230,
      y: 70,
      w: 170,
      h: 110,
      title: "CHAT",
      lines: ["sessions and", "the transcript"],
    },
    {
      id: "router",
      x: 490,
      y: 70,
      w: 180,
      h: 110,
      title: "ROUTER",
      lines: ["a cheap model reads", "the first prompt"],
    },
    {
      id: "harness",
      x: 760,
      y: 70,
      w: 190,
      h: 110,
      title: "HARNESS",
      lines: ["Claude Code or", "Cursor CLI"],
      foreign: true,
    },
    {
      id: "worktree",
      x: 1020,
      y: 70,
      w: 150,
      h: 110,
      title: "WORKTREE",
      lines: ["agent/<slug>", "branch"],
    },
    {
      id: "outside",
      x: 490,
      y: 330,
      w: 180,
      h: 110,
      title: "OUTSIDE",
      lines: ["Slack, published", "pages, anything sent"],
    },
    {
      id: "proxy",
      x: 760,
      y: 330,
      w: 190,
      h: 110,
      title: "TOOL PROXY",
      lines: ["access checked,", "secrets kept out"],
    },
    {
      id: "branch",
      x: 1020,
      y: 330,
      w: 150,
      h: 110,
      title: "YOUR BRANCH",
      lines: ["nothing lands", "until you accept"],
    },
  ],
  edges: [
    { d: "M140 112 H222", label: { x: 185, y: 102, text: "message", anchor: "middle" } },
    { d: "M230 142 H148", label: { x: 185, y: 160, text: "reply", anchor: "middle" } },
    { d: "M400 125 H482", label: { x: 445, y: 115, text: "first prompt", anchor: "middle" } },
    { d: "M670 125 H752", label: { x: 715, y: 115, text: "pinned pick", anchor: "middle" } },
    { d: "M950 125 H1012", label: { x: 985, y: 115, text: "edits", anchor: "middle" } },
    {
      d: "M800 180 V240 H350 V188",
      label: {
        x: 575,
        y: 230,
        text: "event stream: steps, diffs, files, approval requests",
        anchor: "middle",
      },
    },
    { d: "M880 180 V322", label: { x: 892, y: 290, text: "tool calls", anchor: "start" } },
    { d: "M760 385 H678", label: { x: 715, y: 362, text: "publish, send", anchor: "middle" } },
    { d: "M1095 180 V322", label: { x: 1074, y: 259, text: "accept", anchor: "end" } },
  ],
  approvals: [
    { x: 715, y: 385 },
    { x: 1095, y: 255 },
  ],
  legend: [
    { kind: "approval", x: 10, y: 345, text: "waits for your approval" },
    { kind: "app", x: 10, y: 380, text: "polvo, the app" },
    { kind: "foreign", x: 10, y: 415, text: "a wrapped harness. It runs the model loop." },
  ],
};

export const TALL: DiagramLayout = {
  width: 360,
  height: 850,
  textSize: 12,
  labelSize: 11,
  titleSize: 20,
  nodes: [
    { id: "you", x: 80, y: 10, w: 200, h: 64, title: "YOU", lines: ["define, plan, approve"] },
    { id: "chat", x: 80, y: 124, w: 200, h: 64, title: "CHAT", lines: ["sessions and transcript"] },
    {
      id: "router",
      x: 80,
      y: 238,
      w: 200,
      h: 80,
      title: "ROUTER",
      lines: ["a cheap model reads", "the first prompt"],
    },
    {
      id: "harness",
      x: 80,
      y: 368,
      w: 200,
      h: 80,
      title: "HARNESS",
      lines: ["Claude Code or", "Cursor CLI"],
      foreign: true,
    },
    {
      id: "worktree",
      x: 10,
      y: 498,
      w: 160,
      h: 80,
      title: "WORKTREE",
      lines: ["agent/<slug>", "branch"],
    },
    {
      id: "proxy",
      x: 190,
      y: 498,
      w: 160,
      h: 80,
      title: "TOOL PROXY",
      lines: ["access checked,", "secrets kept out"],
    },
    {
      id: "branch",
      x: 10,
      y: 668,
      w: 160,
      h: 80,
      title: "YOUR BRANCH",
      lines: ["nothing lands", "until you accept"],
    },
    {
      id: "outside",
      x: 190,
      y: 668,
      w: 160,
      h: 80,
      title: "OUTSIDE",
      lines: ["Slack, pages,", "anything sent"],
    },
  ],
  edges: [
    { d: "M150 74 V116", label: { x: 142, y: 103, text: "message", anchor: "end" } },
    { d: "M210 124 V82", label: { x: 218, y: 103, text: "reply", anchor: "start" } },
    { d: "M180 188 V230", label: { x: 190, y: 217, text: "first prompt", anchor: "start" } },
    { d: "M180 318 V360", label: { x: 190, y: 347, text: "pinned pick", anchor: "start" } },
    {
      d: "M80 408 H40 V156 H72",
      label: {
        x: 30,
        y: 282,
        text: "event stream: steps, diffs, files",
        anchor: "middle",
        vertical: true,
      },
    },
    { d: "M130 448 V490", label: { x: 122, y: 477, text: "edits", anchor: "end" } },
    { d: "M230 448 V490", label: { x: 238, y: 477, text: "tool calls", anchor: "start" } },
    { d: "M90 578 V660", label: { x: 110, y: 627, text: "accept", anchor: "start" } },
    { d: "M270 578 V660", label: { x: 290, y: 627, text: "publish", anchor: "start" } },
  ],
  approvals: [
    { x: 90, y: 623 },
    { x: 270, y: 623 },
  ],
  legend: [
    { kind: "approval", x: 10, y: 782, text: "waits for your approval" },
    { kind: "app", x: 10, y: 808, text: "polvo, the app" },
    { kind: "foreign", x: 10, y: 834, text: "a wrapped harness: it runs the loop" },
  ],
};

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function labelBox(label: DiagramLabel, size: number): Box {
  const length = label.text.length * size * MONO_ADVANCE;
  const anchor = label.anchor ?? "start";
  const start = anchor === "start" ? 0 : anchor === "middle" ? -length / 2 : -length;
  if (label.vertical) {
    // rotated -90deg around (x, y): the run goes up the page, glyphs sit left of the baseline
    return {
      x0: label.x - size,
      x1: label.x + 3,
      y0: label.y - start - length,
      y1: label.y - start,
    };
  }
  return { x0: label.x + start, x1: label.x + start + length, y0: label.y - size, y1: label.y + 3 };
}

/** Arithmetic sanity for a layout. Returns human-readable problems; empty means none found. */
export function layoutProblems(layout: DiagramLayout): string[] {
  const problems: string[] = [];
  const canvas: Box = { x0: 0, y0: 0, x1: layout.width, y1: layout.height };
  const inside = (b: Box) =>
    b.x0 >= canvas.x0 && b.y0 >= canvas.y0 && b.x1 <= canvas.x1 && b.y1 <= canvas.y1;
  const nodeBoxes = layout.nodes.map((n) => ({
    id: n.id,
    box: { x0: n.x, y0: n.y, x1: n.x + n.w, y1: n.y + n.h },
  }));

  for (const n of layout.nodes) {
    const room = n.w - 2 * NODE_PAD;
    for (const line of n.lines) {
      const width = line.length * layout.textSize * MONO_ADVANCE;
      if (width > room)
        problems.push(`${n.id}: "${line}" is ${width.toFixed(0)} wide, room ${room}`);
    }
    const titleWidth = n.title.length * layout.titleSize * TITLE_ADVANCE;
    if (titleWidth > room) {
      problems.push(
        `${n.id}: title "${n.title}" may be ${titleWidth.toFixed(0)} wide, room ${room}`,
      );
    }
    const needed = NODE_PAD + layout.titleSize + n.lines.length * layout.textSize * 1.5 + NODE_PAD;
    if (needed > n.h) problems.push(`${n.id}: needs ${needed.toFixed(0)} tall, has ${n.h}`);
  }
  nodeBoxes.forEach((a, i) => {
    if (!inside(a.box)) problems.push(`${a.id}: outside the drawing`);
    for (const b of nodeBoxes.slice(i + 1)) {
      if (overlaps(a.box, b.box)) problems.push(`${a.id} overlaps ${b.id}`);
    }
  });

  const labels = layout.edges.flatMap((e) => (e.label ? [e.label] : []));
  const labelBoxes = labels.map((l) => ({ text: l.text, box: labelBox(l, layout.labelSize) }));
  labelBoxes.forEach((l, i) => {
    if (!inside(l.box)) problems.push(`label "${l.text}": outside the drawing`);
    for (const n of nodeBoxes) {
      if (overlaps(l.box, n.box)) problems.push(`label "${l.text}" overlaps ${n.id}`);
    }
    for (const other of labelBoxes.slice(i + 1)) {
      if (overlaps(l.box, other.box)) problems.push(`label "${l.text}" overlaps "${other.text}"`);
    }
  });

  for (const a of layout.approvals) {
    const box: Box = {
      x0: a.x - APPROVAL_R,
      y0: a.y - APPROVAL_R,
      x1: a.x + APPROVAL_R,
      y1: a.y + APPROVAL_R,
    };
    for (const n of nodeBoxes) {
      if (overlaps(box, n.box)) problems.push(`approval at ${a.x},${a.y} overlaps ${n.id}`);
    }
    for (const l of labelBoxes) {
      if (overlaps(box, l.box)) problems.push(`approval at ${a.x},${a.y} overlaps "${l.text}"`);
    }
  }

  for (const item of layout.legend) {
    const box: Box = {
      x0: item.x,
      y0: item.y - 14,
      x1: item.x + 36 + item.text.length * layout.textSize * MONO_ADVANCE,
      y1: item.y + 14,
    };
    if (!inside(box)) problems.push(`legend "${item.text}": outside the drawing`);
    for (const n of nodeBoxes) {
      if (overlaps(box, n.box)) problems.push(`legend "${item.text}" overlaps ${n.id}`);
    }
    for (const l of labelBoxes) {
      if (overlaps(box, l.box)) problems.push(`legend "${item.text}" overlaps "${l.text}"`);
    }
  }
  return problems;
}
