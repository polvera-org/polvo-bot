import { AgentCharacter, Button, IconButton, useCharacterCues, usePolvoMotion } from "@polvo/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import { BOARD, CONNECTIONS, CONTROLS } from "../content";
import { Icon } from "../lib/icons";
import { useInView } from "../lib/hooks";

const FIRST = 122;
const INTERVAL = 3600;

function builder(id: number) {
  return BOARD.owners.builders[id % 2]!;
}

function ticket(id: number, lane: number, bottom: boolean, approved = false) {
  const [title, tests] = BOARD.tasks[(id - FIRST) % BOARD.tasks.length]!;
  const owner =
    lane === 0 ? BOARD.owners.planners[id % 2]! : lane === 2 ? BOARD.owners.reviewer : builder(id);
  const status = approved ? BOARD.approved : (BOARD.status[lane] ?? BOARD.passed(tests));
  return { id, title, lane, bottom, owner, status, approved };
}

// The two rows advance alternately. Only the queue head and its neighbour are
// rendered, even if the visitor leaves the demo running for a long time.
function snapshot(step: number, approved: number) {
  const ready = FIRST + 2 + step;
  const next = FIRST + approved;
  const cards = [0, 1, 2].flatMap((lane) => {
    const id = ready + (2 - lane) * 2;
    return [ticket(id, lane, id % 2 === 1), ticket(id + 1, lane, id % 2 === 0)];
  });
  if (next < ready) cards.push(ticket(next, 3, false));
  if (approved) cards.push(ticket(next - 1, 3, true, true));
  else cards.push(ticket(next + 1, 3, true));
  const updates = [
    BOARD.ready(ready - 1),
    BOARD.assigned(ready + 3, builder(ready + 3)),
    BOARD.reviewing(ready + 1),
  ];
  return { cards, next, pending: ready - next, update: step ? updates[step % 3] : BOARD.opening };
}

export function WorkBoard({ onToggleMotion }: { onToggleMotion: () => void }) {
  const [ref, visible] = useInView<HTMLDivElement>();
  const motion = usePolvoMotion();
  const [step, setStep] = useState(0);
  const [approved, setApproved] = useState(0);
  const { props, hop, emote } = useCharacterCues("idle");
  const { cards, next, pending, update } = snapshot(step, approved);
  const previous = useRef(new Map<string, { x: number; y: number }>());
  const lastWidth = useRef(0);

  function advance() {
    setStep((value) => value + 1);
  }

  useEffect(() => {
    if (!visible || !motion) return;
    const timer = window.setTimeout(advance, INTERVAL);
    return () => window.clearTimeout(timer);
  }, [visible, motion, step]);

  // Measure relative to the board so scrolling never offsets a moving ticket.
  useLayoutEffect(() => {
    const board = ref.current;
    if (!board || !motion || !visible) {
      previous.current.clear();
      return;
    }
    if (board.offsetWidth !== lastWidth.current) previous.current.clear();
    lastWidth.current = board.offsetWidth;
    const positions = new Map<string, { x: number; y: number }>();
    const animations: Animation[] = [];
    for (const card of board.querySelectorAll<HTMLElement>("[data-ticket]")) {
      const id = card.dataset.ticket!;
      const rect = { x: card.offsetLeft, y: card.offsetTop };
      positions.set(id, rect);
      const from = previous.current.get(id);
      if (!previous.current.size || !card.animate) continue;
      const x = from ? from.x - rect.x : 0;
      const y = from ? from.y - rect.y : 0;
      if (from && !x && !y) continue;
      // On phones the flow wraps to a second pair of columns.
      const start =
        !from || (x && y)
          ? { opacity: 0, transform: "translateY(8px)" }
          : { transform: `translate(${x}px,${y}px)` };
      animations.push(
        card.animate([start, { opacity: 1, transform: "none" }], {
          duration: 420,
          easing: "cubic-bezier(.2,.75,.25,1)",
        }),
      );
    }
    previous.current = positions;
    return () => animations.forEach((animation) => animation.cancel());
  }, [ref, step, approved, motion, visible]);

  return (
    <div ref={ref} className="board" id="board" role="region" aria-label={BOARD.heading}>
      <div className="dispatch">
        <AgentCharacter
          {...props}
          alive
          seed={CAST_SEEDS.polvo}
          size={88}
          name="Polvo"
          onClick={motion ? hop : undefined}
          className="supervisor"
        />
        <div className="dispatch-copy">
          <span className="eyebrow">
            {BOARD.heading} · {BOARD.demo}
          </span>
          <p>{update}</p>
        </div>
        <div className="dispatch-tools">
          <IconButton
            size="sm"
            aria-label={motion ? CONTROLS.pause : CONTROLS.play}
            icon={<Icon name={motion ? "pause" : "play"} size={15} weight="fill" />}
            onClick={onToggleMotion}
          />
          <IconButton
            size="sm"
            aria-label={BOARD.next}
            icon={<Icon name="arrow" />}
            onClick={advance}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={!pending}
            onClick={() => {
              setApproved(approved + 1);
              if (motion) emote("happy", 2);
            }}
          >
            {pending ? `${BOARD.approve} ENG-${next}` : BOARD.empty}
          </Button>
        </div>
      </div>
      <div className="lanes">
        {BOARD.columns.map((name, i) => (
          <div key={name} className="lane" data-lane={i}>
            {name}
            <span>{i === 3 ? pending : 2}</span>
          </div>
        ))}
        {cards.map(({ id, title, lane, owner, status, bottom, approved: done }) => {
          const agent = CONNECTIONS.agents.find((person) => person.name === owner);
          return (
            <div
              key={id}
              className="ticket"
              data-ticket={id}
              data-lane={lane}
              data-offset={bottom || undefined}
              data-approved={done || undefined}
            >
              <span className="mono">ENG-{id}</span>
              <strong>{title}</strong>
              <span className="ticket-owner">
                {agent && <Character seed={agent.seed} size={30} label="" />}
                {owner}
                <span>{status}</span>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
