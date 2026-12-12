/*
 * The loop every job runs, printed directly on the page: no boxes, no cards. Five steps round a
 * ring and two gates where it waits for you.
 *
 * With motion off it is a still picture: every line and every label, nothing travelling.
 */
import { Button, usePolvoMotion } from "@polvo/ui";
import { useState, type CSSProperties } from "react";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import { LOOP } from "../content";
import { px } from "../lib/geometry";
import { useInView, useScript, useWidth } from "../lib/hooks";
import { Icon } from "../lib/icons";
import type { ScriptStep } from "../lib/script";

/** jsdom has no layout, and the first paint has not measured yet. */
const FALLBACK_WIDTH = 720;

const LOOP_STEPS: readonly ScriptStep[] = LOOP.stages.map((stage) => ({
  id: stage.id,
  seconds: stage.gate ? 2.8 : 2.2,
}));

export interface LoopLayout {
  size: number;
  height: number;
  cx: number;
  cy: number;
  radius: number;
  node: number;
  polvo: number;
  /** Each stage's place on the ring, clockwise from the top, and the angle it sits at. */
  points: { x: number; y: number; angle: number }[];
}

export function loopLayout(measured: number, count: number): LoopLayout {
  const size = Math.min(540, Math.max(280, measured));
  const narrow = size < 440;
  const node = narrow ? 42 : 56;
  const radius = size / 2 - (narrow ? 46 : 66);
  const cx = size / 2;
  const cy = radius + node / 2 + 6;
  const points = Array.from({ length: count }, (_, i) => {
    const angle = -90 + (i * 360) / count;
    const rad = (angle * Math.PI) / 180;
    return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad), angle };
  });
  return {
    size,
    height: cy + radius + node / 2 + 30,
    cx,
    cy,
    radius,
    node,
    polvo: narrow ? 88 : 132,
    points,
  };
}

export function LoopDiagram() {
  const motion = usePolvoMotion();
  const [viewRef, inView] = useInView<HTMLDivElement>();
  const [boxRef, width] = useWidth<HTMLDivElement>(FALLBACK_WIDTH);
  const [selected, select] = useState<number | null>(null);
  const at = useScript(LOOP_STEPS, motion && inView && selected === null);
  const stages = LOOP.stages;
  const count = stages.length;
  /* with motion off no step is "now": the picture shows the whole loop at rest */
  const active = selected ?? (motion ? at.index : -1);
  const now = active >= 0 ? stages[active] : undefined;
  const l = loopLayout(width, count);
  const turn = ((at.round * count + active) * 360) / count;
  const frame = { "--node": `${l.node}px` } as CSSProperties;

  return (
    <div ref={viewRef} className="loop" data-step={now?.id ?? "still"}>
      <div ref={boxRef} className="loop__fit">
        <div className="loop__ring" style={{ ...frame, width: l.size, height: l.height }}>
          <svg
            className="loop__lines"
            width={l.size}
            height={l.height}
            viewBox={`0 0 ${l.size} ${l.height}`}
            aria-hidden="true"
          >
            <circle className="loop__track" cx={px(l.cx)} cy={px(l.cy)} r={px(l.radius)} />
            {l.points.map((point, i) => {
              /* an arrowhead half-way to the next step: the loop runs clockwise */
              const mid = ((point.angle + 180 / count) * Math.PI) / 180;
              const x = l.cx + l.radius * Math.cos(mid);
              const y = l.cy + l.radius * Math.sin(mid);
              return (
                <path
                  key={stages[i]!.id}
                  className="loop__arrow"
                  d="M -4 -5 L 4 0 L -4 5 Z"
                  transform={`translate(${px(x)} ${px(y)}) rotate(${px(point.angle + 180 / count + 90)})`}
                />
              );
            })}
          </svg>

          {motion ? (
            <span
              className="loop__hand"
              style={{ left: l.cx, top: l.cy, transform: `rotate(${px(turn)}deg)` }}
            >
              <span className="loop__marker" style={{ top: -l.radius }} />
            </span>
          ) : null}

          <div className="loop__centre" style={{ left: l.cx, top: l.cy }}>
            <Character
              seed={CAST_SEEDS.polvo}
              size={l.polvo}
              expression={now?.state ?? "idle"}
              label=""
            />
            {now ? (
              <p className={now.gate ? "loop__now loop__now--gate" : "loop__now"}>
                {now.gate ? LOOP.gateWaiting : now.label}
              </p>
            ) : null}
          </div>

          <ol className="loop__nodes" aria-hidden="true">
            {stages.map((stage, i) => {
              const point = l.points[i]!;
              const passed = stage.gate && active > i;
              const cls = [
                "loop__node",
                stage.gate && "loop__node--gate",
                i === active && "is-on",
                passed && "is-passed",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <li key={stage.id} className={cls} style={{ left: px(point.x), top: px(point.y) }}>
                  <span className="loop__dot">
                    {stage.gate ? (
                      <Icon name={passed ? "check" : "alert"} size={Math.round(l.node * 0.5)} />
                    ) : (
                      <Icon
                        name={stage.icon ?? "plan"}
                        size={Math.round(l.node * 0.46)}
                        weight="regular"
                      />
                    )}
                  </span>
                  {stage.gate ? (
                    <span className="you-dot loop__you">
                      <Icon name="you" size={12} />
                    </span>
                  ) : null}
                  <span className="loop__label">{stage.label}</span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      <ol className="loop__list">
        {stages.map((stage, i) => (
          <li
            key={stage.id}
            className={[stage.gate && "is-gate", i === active && "is-on"].filter(Boolean).join(" ")}
          >
            <h3>
              <Button
                variant="ghost"
                size="sm"
                aria-label={stage.gate ? stage.label + ". " + stage.text : undefined}
                aria-pressed={selected === i}
                onClick={() => select(selected === i ? null : i)}
              >
                {stage.gate ? (
                  <span className="gate-mark">
                    <Icon name="alert" size={13} />
                  </span>
                ) : null}
                {stage.label}
              </Button>
            </h3>
            <p>{stage.text}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
